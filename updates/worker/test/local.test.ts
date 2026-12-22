// The Worker in Wrangler's local mode, on a local R2 bucket in a temporary
// folder. Wrangler gets an empty home and no Cloudflare variables, so it has
// no account to reach.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const here = join(import.meta.dirname, "..");
const wrangler = join(here, "node_modules", "wrangler", "bin", "wrangler.js");
const temp = mkdtempSync(join(tmpdir(), "jamarq-updates-"));
const state = join(temp, "state");
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(CLOUDFLARE|CF)_/.test(name)),
  ),
  HOME: temp,
  USERPROFILE: temp,
  XDG_CONFIG_HOME: temp,
  WRANGLER_SEND_METRICS: "false",
  CI: "true",
};

const KEY = "local-test-key";
const file = randomBytes(300_000);
const manifest = Buffer.from("a manifest\nwith exact bytes\n");
const NAME = "scratch-app-1.0.0-macos-aarch64.app.zip";
let base = "";
let server: ReturnType<typeof spawn>;

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

before(async () => {
  for (const [name, bytes] of [
    ["latest", manifest],
    [NAME, file],
  ] as const) {
    const path = join(temp, name);
    writeFileSync(path, bytes);
    execFileSync(
      process.execPath,
      [
        wrangler,
        "r2",
        "object",
        "put",
        `jamarq-updates/scratch-app/macos-aarch64/${name}`,
        "--file",
        path,
        "--local",
        "--persist-to",
        state,
      ],
      { cwd: here, env, stdio: "pipe" },
    );
  }
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const hash = createHash("sha256").update(KEY).digest("hex");
  server = spawn(
    process.execPath,
    [
      wrangler,
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      "0",
      "--persist-to",
      state,
      "--var",
      `APP_KEY_SHA256_SCRATCH_APP:${hash}`,
    ],
    { cwd: here, env, stdio: "pipe" },
  );
  let said = "";
  server.stdout!.on("data", (chunk) => (said += chunk));
  server.stderr!.on("data", (chunk) => (said += chunk));
  for (let tries = 0; tries < 300; tries += 1) {
    if (
      await fetch(`${base}/version`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the local Worker did not start:\n${said}`);
});

after(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((resolve) => server.once("exit", resolve));
    server.kill("SIGTERM");
    await gone;
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
});

const ask = (name: string, init: RequestInit = {}, key = KEY) =>
  fetch(`${base}/v1/scratch-app/macos-aarch64/${name}`, {
    ...init,
    headers: { authorization: `Bearer ${key}`, ...init.headers },
  });

test("serves the exact bytes, whole, by HEAD and by range", async () => {
  const latest = await ask("latest", { headers: { "accept-encoding": "gzip, br" } });
  assert.equal(latest.headers.get("content-encoding"), null);
  assert.deepEqual(Buffer.from(await latest.arrayBuffer()), manifest);

  const whole = await ask(NAME);
  assert.equal(whole.headers.get("content-length"), String(file.length));
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), file);

  const head = await ask(NAME, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), String(file.length));

  const part = await ask(NAME, { headers: { range: "bytes=1000-1999" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 1000-1999/${file.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), file.subarray(1000, 2000));

  const tail = await ask(NAME, { headers: { range: "bytes=-10" } });
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), file.subarray(-10));

  assert.equal((await ask(NAME, { headers: { range: `bytes=${file.length}-` } })).status, 416);
});

test("answers a wrong key as it answers nothing", async () => {
  const wrong = await ask("latest", {}, "wrong");
  const nothing = await fetch(`${base}/nothing`);
  assert.equal(wrong.status, 404);
  assert.equal(await wrong.text(), await nothing.text());
  assert.equal(wrong.headers.get("content-type"), nothing.headers.get("content-type"));
});
