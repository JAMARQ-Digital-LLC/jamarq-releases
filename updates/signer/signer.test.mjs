// The signing helper with its software stand-in: the real guard key, the
// Secure Enclave and Touch ID are never touched. Needs macOS.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { openManifest, payloadBytes } from "../format.mjs";
import { run as command } from "../publish/cli.mjs";
import { helperSigner } from "../publish/signer.mjs";

/** The command without its look inside the files, which are not real apps here (publish/scan.test.mjs has that). */
const run = (args, options) => command(args, { scan: () => {}, ...options });

const skip = process.platform !== "darwin" && "the helper is built only on macOS";
const source = (name) => join(import.meta.dirname, name);

let temp;
let helper;
before(() => {
  if (skip) return;
  temp = mkdtempSync(join(tmpdir(), "jamarq-signer-"));
  helper = join(temp, "update-key-standin");
  execFileSync("swiftc", [
    "-parse-as-library",
    source("core.swift"),
    source("test/standin.swift"),
    "-o",
    helper,
  ]);
});
after(() => temp && rmSync(temp, { recursive: true, force: true }));

/** A folder of its own for each test. */
const place = () => {
  const folder = mkdtempSync(join(temp, "t-"));
  return {
    folder,
    key: join(folder, "store", "signing-key.json"),
    offline: join(folder, "offline.json"),
    prompts: join(folder, "prompts"),
  };
};

function call(at, args, { env = {}, input } = {}) {
  const result = spawnSync(helper, args, {
    env: { PATH: process.env.PATH, STANDIN_PROMPTS: at.prompts, ...env },
    input,
  });
  return { status: result.status, out: result.stdout, said: result.stderr.toString() };
}
const make = (at, env) =>
  call(at, ["make", "--key", at.key, "--offline-copy", at.offline], { env });
const restore = (at, env) =>
  call(at, ["restore", "--key", at.key, "--offline-copy", at.offline], { env });
const sign = (at, input, env) => call(at, ["sign", "--key", at.key], { input, env });
const signRelease = (at, payloads, env) =>
  call(at, ["sign-release", "--key", at.key], {
    input: JSON.stringify(payloads.map((one) => Buffer.from(one).toString("base64"))),
    env,
  });
const prompts = (at) => (existsSync(at.prompts) ? readFileSync(at.prompts, "utf8") : "");
const publicKey = (made) => Buffer.from(made.out.toString().trim(), "hex");

const fields = {
  app: "scratch-app",
  platform: "macos-aarch64",
  version: "1.2.3",
  size: 9,
  sha256: "a".repeat(64),
  notes: "Notes.",
  published: "2027-01-05T12:00:00Z",
};
const payload = payloadBytes(fields);

/** A signature the apps would accept, or a throw. */
const accepts = (signature, key) =>
  openManifest(Buffer.concat([Buffer.from(`${signature.toString("hex")}\n`), payload]), [key]);

test("make stores the key, writes the offline copy once and checks it comes back", { skip }, () => {
  const at = place();
  const made = make(at);
  assert.equal(made.status, 0, made.said);
  assert.equal(publicKey(made).length, 32);
  const copy = JSON.parse(readFileSync(at.offline, "utf8"));
  assert.equal(copy.publicKey, made.out.toString().trim());
  for (const path of [at.offline, at.key]) assert.equal(statSync(path).mode & 0o777, 0o600, path);
  assert.ok(!readFileSync(at.key, "utf8").includes(copy.privateKey));
  assert.ok(
    !Buffer.from(JSON.parse(readFileSync(at.key, "utf8")).sealed, "base64")
      .toString("hex")
      .includes(copy.privateKey),
  );
  assert.equal(prompts(at), "check the stored update key\n");
  assert.ok(!made.out.toString().includes(copy.privateKey) && !made.said.includes(copy.privateKey));

  assert.match(make(at).said, /already a key/);
  rmSync(at.key);
  const written = readFileSync(at.offline);
  assert.equal(make(at).status, 1, "an offline copy is never written over");
  assert.ok(readFileSync(at.offline).equals(written));
});

test("sign gives a signature the apps accept and says what is being signed", { skip }, () => {
  const at = place();
  const key = publicKey(make(at));
  writeFileSync(at.prompts, "");
  const signed = sign(at, payload);
  assert.equal(signed.status, 0, signed.said);
  assert.equal(signed.out.length, 64);
  assert.equal(accepts(signed.out, key).version, "1.2.3");
  assert.equal(prompts(at), "sign scratch-app 1.2.3 for macos-aarch64\n");
  assert.equal(call(at, ["public", "--key", at.key]).out.toString().trim(), key.toString("hex"));
});

test("only a manifest is signed, and nothing else reaches the fingerprint", { skip }, () => {
  const at = place();
  make(at);
  writeFileSync(at.prompts, "");
  const changed = (more) => JSON.stringify({ ...JSON.parse(payload), ...more });
  for (const input of [
    "anything at all",
    "{}",
    changed({ format: 2 }),
    changed({ app: "scratch-app\nsign nothing" }),
    changed({ app: "scratch-app\n" }),
    changed({ version: "1.2" }),
    changed({ platform: "linux" }),
    changed({ sha256: "x" }),
    changed({ notes: "x".repeat(70000) }),
  ]) {
    const refused = sign(at, input);
    assert.equal(refused.status, 1, input.slice(0, 60));
    assert.equal(refused.out.length, 0);
  }
  assert.equal(prompts(at), "");
});

const windows = payloadBytes({ ...fields, platform: "windows-x86_64" });

test("sign-release signs both with one prompt, in the order given", { skip }, () => {
  const at = place();
  const key = publicKey(make(at));
  for (const order of [
    [payload, windows],
    [windows, payload],
  ]) {
    writeFileSync(at.prompts, "");
    const signed = signRelease(at, order);
    assert.equal(signed.status, 0, signed.said);
    assert.equal(signed.out.length, 128);
    assert.equal(prompts(at), "sign scratch-app 1.2.3 for Mac and Windows\n");
    for (const [index, one] of order.entries()) {
      const signature = signed.out.subarray(64 * index, 64 * (index + 1));
      const manifest = Buffer.concat([Buffer.from(`${signature.toString("hex")}\n`), one]);
      assert.equal(openManifest(manifest, [key]).platform, JSON.parse(one).platform);
    }
  }
  for (const [one, computer] of [
    [payload, "Mac"],
    [windows, "Windows"],
  ]) {
    writeFileSync(at.prompts, "");
    assert.equal(signRelease(at, [one]).out.length, 64);
    assert.equal(prompts(at), `sign scratch-app 1.2.3 for ${computer}\n`);
  }
});

test("sign-release refuses anything but one release, before the vault", { skip }, () => {
  const at = place();
  make(at);
  writeFileSync(at.prompts, "");
  const other = (more) => payloadBytes({ ...fields, platform: "windows-x86_64", ...more });
  const encode = (value) => value.toString("base64");
  const refusals = {
    "two apps": [payload, other({ app: "other-app" })],
    "two versions": [payload, other({ version: "1.2.4" })],
    "one platform twice": [payload, payload],
    "three payloads": [payload, windows, windows],
    none: [],
    "junk beside a manifest": [payload, Buffer.from("junk")],
  };
  const inputs = {
    ...Object.fromEntries(
      Object.entries(refusals).map(([name, list]) => [name, JSON.stringify(list.map(encode))]),
    ),
    "not JSON": "junk",
    "not an array": JSON.stringify({ payload: encode(payload) }),
    "not base64": JSON.stringify(["!!!"]),
    "not strings": "[1, 2]",
    "too much input": `${JSON.stringify([encode(payload)])}${" ".repeat(200000)}`,
  };
  for (const [name, input] of Object.entries(inputs)) {
    const refused = call(at, ["sign-release", "--key", at.key], { input });
    assert.equal(refused.status, 1, name);
    assert.equal(refused.out.length, 0, name);
  }
  assert.equal(prompts(at), "");
});

test("can says which commands this build knows, without the vault", { skip }, () => {
  const at = place();
  for (const known of ["sign-release", "sign", "can"]) {
    assert.equal(call(at, ["can", known]).status, 0, known);
  }
  for (const args of [["can", "fly"], ["can"], ["can", "sign", "more"]]) {
    assert.equal(call(at, args).status, 1, args.join(" "));
  }
  assert.equal(prompts(at), "");
  assert.ok(!existsSync(at.key));
});

test("a release is published through the helper with one prompt", { skip }, async () => {
  const at = place();
  const key = publicKey(make(at));
  const mac = join(at.folder, "app.zip");
  const installer = join(at.folder, "setup.exe");
  writeFileSync(mac, "PK release");
  writeFileSync(installer, "MZ release");
  const feed = join(at.folder, "feed");
  process.env.STANDIN_PROMPTS = at.prompts;
  writeFileSync(at.prompts, "");
  await run(
    [
      "publish",
      "--app",
      "scratch-app",
      "--version",
      "2.0.0",
      "--file",
      `macos-aarch64=${mac}`,
      "--file",
      `windows-x86_64=${installer}`,
      "--store",
      `dir:${feed}`,
      "--signer-helper",
      helper,
      "--signer-key",
      at.key,
      "--apply",
    ],
    { log: () => {} },
  );
  delete process.env.STANDIN_PROMPTS;
  assert.equal(prompts(at), "sign scratch-app 2.0.0 for Mac and Windows\n");
  for (const platform of ["macos-aarch64", "windows-x86_64"]) {
    const manifest = readFileSync(join(feed, `scratch-app/${platform}/latest`));
    assert.equal(openManifest(manifest, [key]).platform, platform);
  }
});

test("a helper that does not know sign-release is told apart", { skip }, async () => {
  const at = place();
  const old = join(at.folder, "old-helper");
  // What a helper built before `can` does with it: the usage, and exit 1.
  writeFileSync(
    old,
    `#!/bin/sh\n[ "$1" = public ] && { echo ${"ab".repeat(32)}; exit 0; }\necho usage >&2\nexit 1\n`,
    { mode: 0o755 },
  );
  assert.equal(await helperSigner(old).canSignRelease(), false);
  assert.equal(await helperSigner(helper, (make(at), at.key)).canSignRelease(), true);
});

test("a cancelled prompt signs nothing", { skip }, () => {
  const at = place();
  make(at);
  const refused = sign(at, payload, { STANDIN_REFUSE: "1" });
  assert.equal(refused.status, 1);
  assert.equal(refused.out.length, 0);
});

test("after fingerprints change, the offline copy restores the same key", { skip }, () => {
  const at = place();
  const key = publicKey(make(at));
  const changed = { STANDIN_PRINTS: "second" };
  const lost = sign(at, payload, changed);
  assert.equal(lost.status, 1);
  assert.match(lost.said, /run restore with the offline copy/);

  const restored = restore(at, changed);
  assert.equal(restored.status, 0, restored.said);
  assert.ok(publicKey(restored).equals(key));
  accepts(sign(at, payload, changed).out, key);
});

test("restore also works on a Mac with no key file", { skip }, () => {
  const at = place();
  const key = publicKey(make(at));
  rmSync(at.key);
  assert.equal(restore(at).status, 0);
  accepts(sign(at, payload).out, key);
});

test("a restore that is refused leaves the old key file as it was", { skip }, () => {
  const at = place();
  make(at);
  const stored = readFileSync(at.key);
  assert.equal(restore(at, { STANDIN_REFUSE: "1" }).status, 1);
  assert.ok(readFileSync(at.key).equals(stored));
  assert.ok(!existsSync(`${at.key}.new`));
});

test("a make whose check fails keeps the offline copy and stores nothing", { skip }, () => {
  const at = place();
  const failed = make(at, { STANDIN_REFUSE: "1" });
  assert.equal(failed.status, 1);
  assert.match(failed.said, /Keep the copy/);
  assert.ok(existsSync(at.offline));
  assert.ok(!existsSync(at.key));
  assert.equal(restore(at).status, 0);
});

test("restore refuses a damaged copy and another key's file", { skip }, () => {
  const at = place();
  make(at);
  const other = place();
  make(other);
  const stored = readFileSync(at.key);
  const clash = call(at, ["restore", "--key", at.key, "--offline-copy", other.offline]);
  assert.match(clash.said, /different key/);
  assert.ok(readFileSync(at.key).equals(stored));

  const copy = JSON.parse(readFileSync(other.offline, "utf8"));
  copy.publicKey = JSON.parse(readFileSync(at.offline, "utf8")).publicKey;
  writeFileSync(at.offline, JSON.stringify(copy));
  assert.match(restore(at).said, /damaged/);
});

test("the spare is only ever in its offline copy", { skip }, () => {
  const at = place();
  const made = call(at, ["make-spare", "--offline-copy", at.offline]);
  assert.equal(made.status, 0, made.said);
  assert.equal(JSON.parse(readFileSync(at.offline, "utf8")).publicKey, made.out.toString().trim());
  assert.equal(prompts(at), "");
});

test("an offline copy is not written inside a repository", { skip }, () => {
  const at = place();
  mkdirSync(join(at.folder, ".git"));
  assert.match(make(at).said, /inside a repository/);
  assert.ok(!existsSync(at.offline) && !existsSync(at.key));
});

test("publishing signs through the helper", { skip }, async () => {
  const at = place();
  const key = publicKey(make(at));
  const file = join(at.folder, "app.zip");
  writeFileSync(file, "PK through the helper");
  process.env.STANDIN_PROMPTS = at.prompts;
  writeFileSync(at.prompts, "");
  const feed = join(at.folder, "feed");
  const args = [
    "publish",
    "--app",
    "scratch-app",
    "--platform",
    "macos-aarch64",
    "--version",
    "2.0.0",
    "--file",
    file,
    "--store",
    `dir:${feed}`,
    "--signer-helper",
    helper,
    "--signer-key",
    at.key,
  ];
  await run(args, { log: () => {} });
  assert.equal(prompts(at), "", "a dry run asks for no fingerprint");
  const absent = args.map((arg) => (arg === helper ? join(at.folder, "no-helper") : arg));
  await run(absent, { log: () => {} }); // a dry run does not even start the helper
  await run([...args, "--apply"], { log: () => {} });
  delete process.env.STANDIN_PROMPTS;
  const manifest = readFileSync(join(feed, "scratch-app/macos-aarch64/latest"));
  assert.equal(openManifest(manifest, [key]).version, "2.0.0");
  assert.equal(prompts(at), "sign scratch-app 2.0.0 for macos-aarch64\n");
  assert.ok(helperSigner(helper, at.key).publicKey.equals(key));
});

test("the real guard key's source still type-checks", { skip }, () => {
  execFileSync("swiftc", [
    "-typecheck",
    "-parse-as-library",
    source("core.swift"),
    source("secure-enclave.swift"),
  ]);
});
