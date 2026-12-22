// The publish command, against a folder, a stand-in R2 and throwaway keys.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileName, openManifest, sha256 } from "../format.mjs";
import { vectors } from "../vectors/make.mjs";
import { run } from "./cli.mjs";
import { publish, withdraw } from "./publish.mjs";
import { throwawaySigner } from "./signer.mjs";
import { dirStore } from "./store-dir.mjs";
import { r2Store, signRequest } from "./store-r2.mjs";

const temps = [];
const temp = () => {
  temps.push(mkdtempSync(join(tmpdir(), "jamarq-publish-")));
  return temps.at(-1);
};
after(() => temps.forEach((path) => rmSync(path, { recursive: true, force: true })));

const APP = "scratch-app";
const PLATFORM = "macos-aarch64";
const PREFIX = `${APP}/${PLATFORM}/`;
const signer = throwawaySigner();
const zip = (text) => Buffer.from(`PK ${text}`);

const release = (store, version, more = {}) =>
  publish({
    store,
    signer,
    app: APP,
    platform: PLATFORM,
    version,
    file: zip(version),
    apply: true,
    ...more,
  });
const back = (store, more = {}) =>
  withdraw({ store, app: APP, platform: PLATFORM, apply: true, ...more });
const live = async (store) => {
  const bytes = await store.get(`${PREFIX}latest`);
  return bytes && openManifest(bytes, [signer.publicKey]);
};

/** A store that records its writes and can be told to misbehave. */
function watched(store, { corrupt, fail } = {}) {
  const writes = [];
  return {
    ...store,
    writes,
    async put(key, bytes) {
      if (fail?.test(key)) throw new Error("the connection dropped");
      writes.push(`put ${key.slice(PREFIX.length)}`);
      await store.put(key, corrupt?.test(key) ? Buffer.from(bytes).subarray(0, -1) : bytes);
    },
    async delete(key) {
      writes.push(`delete ${key.slice(PREFIX.length)}`);
      await store.delete(key);
    },
  };
}

test("the shared test files are what make.mjs builds", () => {
  for (const [name, bytes] of Object.entries(vectors())) {
    assert.ok(readFileSync(new URL(`../vectors/${name}`, import.meta.url)).equals(bytes), name);
  }
});

test("every shared case reads as it says, except what only an app knows", () => {
  const files = vectors();
  const keys = files["keys.txt"]
    .toString()
    .trim()
    .split("\n")
    .map((key) => Buffer.from(key, "hex"));
  const appOnly = new Set(["available", "not_newer", "wrong_app", "wrong_platform"]);
  for (const line of files["cases.tsv"].toString().trim().split("\n")) {
    const [name, , , expected] = line.split("\t");
    let got = null;
    try {
      openManifest(files[name], keys);
    } catch (error) {
      got = error.code;
    }
    assert.equal(got, appOnly.has(expected) ? null : expected, line);
  }
});

test("without apply, nothing is written or signed", async () => {
  const store = watched(dirStore(temp()));
  const unused = { publicKey: signer.publicKey, sign: () => assert.fail("a dry run signed") };
  const result = await publish({
    store,
    signer: unused,
    app: APP,
    platform: PLATFORM,
    version: "1.0.0",
    file: zip("a"),
  });
  assert.equal(result.dryRun, true);
  await release(store, "1.0.0");
  store.writes.length = 0;
  assert.equal((await withdraw({ store, app: APP, platform: PLATFORM })).dryRun, true);
  assert.deepEqual(store.writes, []);
});

test("the file goes up first and the manifest apps read goes last", async () => {
  const store = watched(dirStore(temp()));
  await release(store, "1.0.0", { notes: "First one." });
  assert.deepEqual(store.writes, [
    `put ${fileName(APP, PLATFORM, "1.0.0")}`,
    "put versions/1.0.0",
    "put latest",
  ]);
  const manifest = await live(store);
  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.notes, "First one.");
  assert.equal(manifest.size, zip("1.0.0").length);
  assert.equal(manifest.sha256, sha256(zip("1.0.0")));
});

test("a file that does not read back leaves the feed as it was", async () => {
  const folder = dirStore(temp());
  await release(folder, "1.0.0");
  const store = watched(folder, { corrupt: /\.zip$/ });
  await assert.rejects(release(store, "1.1.0"), /did not read back/);
  assert.equal((await live(folder)).version, "1.0.0");
  assert.ok(!store.writes.includes("put latest"));
});

test("an interrupted publish can be run again", async () => {
  const folder = dirStore(temp());
  await release(folder, "1.0.0");
  await assert.rejects(release(watched(folder, { fail: /latest$/ }), "1.1.0"), /dropped/);
  assert.equal((await live(folder)).version, "1.0.0");
  await assert.rejects(
    release(folder, "1.1.0", { file: zip("another build") }),
    /already has another file/,
  );
  await release(folder, "1.1.0");
  assert.equal((await live(folder)).version, "1.1.0");
});

test("a version whose publish stopped is never what a withdraw puts back", async () => {
  const store = dirStore(temp());
  await release(store, "1.0.0");
  await assert.rejects(release(watched(store, { fail: /latest$/ }), "1.1.0"), /dropped/);
  assert.deepEqual((await release(store, "1.2.0")).removed, ["1.1.0"]);
  assert.equal(await store.get(`${PREFIX}${fileName(APP, PLATFORM, "1.1.0")}`), null);
  assert.equal((await back(store)).now, "1.0.0");
});

test("a signature that does not check out never reaches the feed", async () => {
  const store = dirStore(temp());
  const broken = { publicKey: signer.publicKey, sign: async () => Buffer.alloc(64) };
  await assert.rejects(release(store, "1.0.0", { signer: broken }), /signature/);
  assert.equal(await store.get(`${PREFIX}latest`), null);
  await assert.rejects(release(store, "1.0.0", { signer: null }), /no signing key/);
});

test("versions only go up, and a published file never changes", async () => {
  const store = dirStore(temp());
  await release(store, "1.2.0");
  await assert.rejects(release(store, "1.1.0"), /not newer/);
  await assert.rejects(release(store, "1.2.0", { file: zip("another") }), /another file/);
  assert.equal((await release(store, "1.2.0")).already, true);
  await release(store, "1.10.0");
  await assert.rejects(release(store, "1.3.0"), /not newer/);
});

test("the wrong kind of file is refused", async () => {
  const store = dirStore(temp());
  await assert.rejects(
    release(store, "1.0.0", { file: Buffer.from("MZ exe") }),
    /not a macos-aarch64/,
  );
  await assert.rejects(release(store, "1.0"), /MAJOR/);
  await assert.rejects(release(store, "1.0.0", { app: "../x" }), /not an app name/);
});

test("the newest five versions are kept", async () => {
  const store = dirStore(temp());
  for (let minor = 0; minor < 7; minor += 1) await release(store, `1.${minor}.0`);
  const kept = (await store.list(`${PREFIX}versions/`)).map((key) => key.split("/").at(-1)).sort();
  assert.deepEqual(kept, ["1.2.0", "1.3.0", "1.4.0", "1.5.0", "1.6.0"]);
  const files = (await store.list(PREFIX)).filter((key) => key.endsWith(".zip"));
  assert.equal(files.length, 5);
});

test("withdraw puts the previous manifest back, byte for byte", async () => {
  const store = watched(dirStore(temp()));
  await release(store, "1.0.0");
  const first = await store.get(`${PREFIX}latest`);
  await release(store, "1.1.0");
  assert.deepEqual(await back(store), { withdrawn: true, version: "1.1.0", now: "1.0.0" });
  assert.ok((await store.get(`${PREFIX}latest`)).equals(first));
  assert.equal(await store.get(`${PREFIX}${fileName(APP, PLATFORM, "1.1.0")}`), null);
  await assert.rejects(release(store, "1.1.0"), /was withdrawn/);
  await assert.rejects(release(store, "1.0.5"), /not newer/);
  await release(store, "1.1.1");
  assert.equal((await live(store)).version, "1.1.1");
});

test("withdrawing the only version leaves no release", async () => {
  const store = dirStore(temp());
  await release(store, "1.0.0");
  assert.equal((await back(store)).now, null);
  assert.equal(await store.get(`${PREFIX}latest`), null);
  await assert.rejects(back(store), /nothing is published/);
});

test("withdraw never points apps at a missing file", async () => {
  const store = dirStore(temp());
  await release(store, "1.0.0");
  await release(store, "1.1.0");
  await store.delete(`${PREFIX}${fileName(APP, PLATFORM, "1.0.0")}`);
  await assert.rejects(back(store), /did not read back/);
  assert.equal((await live(store)).version, "1.1.0");
});

test("the command is a dry run by default and cannot publish to the real feed yet", async () => {
  const folder = temp();
  const file = join(folder, "app.zip");
  writeFileSync(file, zip("cli"));
  const args = [
    "publish",
    "--app",
    APP,
    "--platform",
    PLATFORM,
    "--version",
    "1.0.0",
    "--file",
    file,
  ];
  const lines = [];
  const log = (line) => lines.push(line);
  assert.equal((await run([...args, "--store", `dir:${folder}/feed`], { log })).dryRun, true);
  assert.equal(
    (await run([...args, "--store", `dir:${folder}/feed`, "--apply"], { log })).published,
    true,
  );
  assert.ok(lines.some((line) => line.startsWith("Trial key")));
  const env = {
    JAMARQ_UPDATES_R2_ACCOUNT_ID: "a",
    JAMARQ_UPDATES_R2_ACCESS_KEY_ID: "b",
    JAMARQ_UPDATES_R2_SECRET_ACCESS_KEY: "c",
  };
  await assert.rejects(run([...args, "--store", "r2", "--apply"], { env, log }), /signing key/);
  await assert.rejects(
    run([...args, "--store", "r2"], { env: {}, log }),
    /set JAMARQ_UPDATES_R2_ACCOUNT_ID/,
  );
  await assert.rejects(run(args, { env, log }), /--store/);
});

test("a key cannot leave the store's folder", async () => {
  const folder = temp();
  writeFileSync(join(folder, "outside"), "secret");
  const store = dirStore(join(folder, "feed"));
  for (const key of ["../outside", "a/../../outside", "/etc/hosts", "a//b", "a b"]) {
    await assert.rejects(store.get(key), /not a feed key/, key);
  }
});

test("a trial key is kept for the next release, and only for a folder", async () => {
  const folder = temp();
  const file = join(folder, "app.zip");
  writeFileSync(file, zip("trial"));
  const keys = [];
  const log = (line) => line.startsWith("Trial key") && keys.push(line);
  const args = (version, store) => [
    "publish",
    "--app",
    APP,
    "--platform",
    PLATFORM,
    "--version",
    version,
    "--file",
    file,
    "--store",
    store,
    "--trial-key",
    join(folder, "trial.pem"),
    "--apply",
  ];
  await run(args("1.0.0", `dir:${folder}/feed`), { log });
  await run(args("1.1.0", `dir:${folder}/feed`), { log });
  assert.equal(keys.length, 2);
  assert.equal(keys[0], keys[1]);
  const env = {
    JAMARQ_UPDATES_R2_ACCOUNT_ID: "a",
    JAMARQ_UPDATES_R2_ACCESS_KEY_ID: "b",
    JAMARQ_UPDATES_R2_SECRET_ACCESS_KEY: "c",
  };
  await assert.rejects(run(args("1.2.0", "r2"), { env, log }), /signing key|folder store/);
});

// AWS's published example for signing a GET with a Range header.
test("requests are signed as AWS's example is", () => {
  const example = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
  const headers = signRequest({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    headers: { range: "bytes=0-9" },
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: example,
    region: "us-east-1",
    date: new Date("2013-05-24T00:00:00Z"),
  });
  assert.match(
    headers.authorization,
    /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/,
  );
});

/** Enough of R2's S3 API, in memory, with two keys to a list page. */
async function standInR2() {
  const objects = new Map();
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, "http://r2");
    const key = url.pathname.replace("/bucket/", "");
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    if (
      !request.headers.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=id/") ||
      request.headers["x-amz-content-sha256"] !== sha256(body)
    ) {
      return response.writeHead(403).end();
    }
    if (url.searchParams.has("list-type")) {
      const prefix = url.searchParams.get("prefix");
      const all = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort();
      const from = Number(url.searchParams.get("continuation-token") ?? 0);
      const more = from + 2 < all.length;
      return response.end(
        all
          .slice(from, from + 2)
          .map((name) => `<Key>${name}</Key>`)
          .join("") +
          `<IsTruncated>${more}</IsTruncated>` +
          (more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""),
      );
    }
    if (request.method === "PUT") objects.set(key, body);
    if (request.method === "DELETE") objects.delete(key);
    if (request.method === "GET" && !objects.has(key)) return response.writeHead(404).end();
    response.end(request.method === "GET" ? objects.get(key) : undefined);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, objects, endpoint: `http://127.0.0.1:${server.address().port}` };
}

test("publish and withdraw work over the S3 API", async () => {
  const { server, objects, endpoint } = await standInR2();
  try {
    const store = r2Store({
      endpoint,
      bucket: "bucket",
      accessKeyId: "id",
      secretAccessKey: "secret",
    });
    for (let minor = 0; minor < 6; minor += 1) await release(store, `1.${minor}.0`);
    assert.equal((await store.list(`${PREFIX}versions/`)).length, 5);
    assert.equal((await back(store)).now, "1.4.0");
    assert.equal((await live(store)).version, "1.4.0");
    assert.ok(objects.has(`${PREFIX}withdrawn/1.5.0`));
    const refused = r2Store({
      endpoint,
      bucket: "bucket",
      accessKeyId: "no",
      secretAccessKey: "secret",
    });
    await assert.rejects(refused.get(`${PREFIX}latest`), /R2 answered 403/);
  } finally {
    server.close();
  }
});
