// The Worker's rules against a stand-in bucket.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileName } from "../../format.mjs";
import {
  handle,
  hasKey,
  isServed,
  parseRange,
  sameDigest,
  type Bucket,
  type Env,
} from "../src/core/feed.ts";

const KEY = "scratch-key";
const OTHER = "other-key";
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const FILE = "0123456789";

function bucket(objects: Record<string, string>): Bucket {
  const stored = (key: string) => ({
    size: objects[key]!.length,
    httpEtag: `"${hash(objects[key]!)}"`,
  });
  return {
    head: async (key) => (key in objects ? stored(key) : null),
    get: async (key, options) => {
      if (!(key in objects)) return null;
      const { offset, length } = options?.range ?? { offset: 0, length: objects[key]!.length };
      const body = new Response(objects[key]!.slice(offset, offset + length)).body!;
      return { ...stored(key), body };
    },
  };
}

const NAME = fileName("scratch-app", "macos-aarch64", "1.2.3");
const env: Env = {
  FEED: bucket({
    "scratch-app/macos-aarch64/latest": "the manifest",
    [`scratch-app/macos-aarch64/${NAME}`]: FILE,
    "scratch-app/macos-aarch64/versions/1.2.3": "a kept manifest",
    "other-app/macos-aarch64/latest": "another manifest",
  }),
  APP_KEY_SHA256_SCRATCH_APP: hash(KEY),
  APP_KEY_SHA256_OTHER_APP: `${hash("old-key")}, ${hash(OTHER)}`,
};

const ask = (
  path: string,
  key: string | null = KEY,
  headers: Record<string, string> = {},
  method = "GET",
) =>
  handle(
    new Request(`https://updates.example${path}`, {
      method,
      headers: { ...(key === null ? {} : { authorization: `Bearer ${key}` }), ...headers },
    }),
    env,
  );

const LATEST = "/v1/scratch-app/macos-aarch64/latest";
const DOWNLOAD = `/v1/scratch-app/macos-aarch64/${NAME}`;

test("an app's key gets its manifest and its file", async () => {
  const manifest = await ask(LATEST);
  assert.equal(manifest.status, 200);
  assert.equal(await manifest.text(), "the manifest");
  assert.equal(manifest.headers.get("cache-control"), "private, no-store, no-transform");
  const file = await ask(DOWNLOAD);
  assert.equal(file.headers.get("content-length"), "10");
  assert.equal(await file.text(), FILE);
});

test("everything refused looks like something that does not exist", async () => {
  const shape = async (response: Response) => [
    response.status,
    [...response.headers],
    await response.text(),
  ];
  const nothing = await shape(await ask("/nothing", null));
  assert.equal(nothing[0], 404);
  const refused = [
    await ask(LATEST, null),
    await ask(LATEST, "wrong-key"),
    await ask(LATEST, OTHER),
    await ask(LATEST, hash(KEY)),
    await ask(LATEST, null, { authorization: KEY }),
    await ask("/v1/no-such-app/macos-aarch64/latest"),
    await ask("/v1/scratch-app/windows-x86_64/latest"),
    await ask("/v1/scratch-app/macos-aarch64/versions/1.2.3"),
    await ask("/v1/scratch-app/macos-aarch64/scratch-app-9.9.9-macos-aarch64.app.zip"),
    await ask(LATEST, KEY, {}, "POST"),
    await ask(LATEST, KEY, {}, "DELETE"),
  ];
  for (const response of refused) {
    assert.deepEqual(await shape(response), nothing);
  }
  const head = await ask(LATEST, "wrong-key", {}, "HEAD");
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
});

test("either of two hashes works while a key is replaced", async () => {
  const path = "/v1/other-app/macos-aarch64/latest";
  assert.equal((await ask(path, "old-key")).status, 200);
  assert.equal((await ask(path, OTHER)).status, 200);
  assert.equal((await ask(path, KEY)).status, 404);
});

test("an app with no usable secret is closed", async () => {
  const bare = { ...env, APP_KEY_SHA256_SCRATCH_APP: "not a hash" };
  assert.equal(await hasKey(bare, "scratch-app", `Bearer ${KEY}`), false);
  assert.equal(await hasKey(env, "unknown", `Bearer ${KEY}`), false);
});

test("HEAD gives the size and no body", async () => {
  const head = await ask(DOWNLOAD, KEY, {}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(await head.text(), "");
});

test("a single byte range is served", async () => {
  for (const [range, body, contentRange] of [
    ["bytes=2-4", "234", "bytes 2-4/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
  ] as const) {
    const part = await ask(DOWNLOAD, KEY, { range });
    assert.equal(part.status, 206, range);
    assert.equal(part.headers.get("content-range"), contentRange);
    assert.equal(part.headers.get("content-length"), String(body.length));
    assert.equal(await part.text(), body);
  }
  const past = await ask(DOWNLOAD, KEY, { range: "bytes=10-" });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), "bytes */10");
  for (const range of ["bytes=0-1,3-4", "bytes=5-2", "items=1-2", "bytes=-"]) {
    assert.equal((await ask(DOWNLOAD, KEY, { range })).status, 200, range);
  }
  const stale = await ask(DOWNLOAD, KEY, { range: "bytes=2-4", "if-range": '"another"' });
  assert.equal(stale.status, 200);
  assert.equal((await ask(DOWNLOAD, "wrong-key", { range: "bytes=10-" })).status, 404);
  assert.equal(parseRange("bytes=-0", 10), "unsatisfiable");
});

test("only an app's own files for that platform are names it serves", () => {
  for (const platform of ["macos-aarch64", "windows-x86_64"]) {
    assert.ok(isServed("scratch-app", platform, fileName("scratch-app", platform, "0.1.0")));
  }
  assert.ok(!isServed("scratch-app", "macos-aarch64", "other-app-1.2.3-macos-aarch64.app.zip"));
  assert.ok(!isServed("scratch-app", "windows-x86_64", NAME));
  assert.ok(!isServed("scratch-app", "macos-aarch64", "scratch-app-1.2-macos-aarch64.app.zip"));
});

test("digests are compared whole", () => {
  assert.ok(sameDigest("abc", "abc"));
  assert.ok(!sameDigest("abc", "abd"));
  assert.ok(!sameDigest("abc", "ab"));
});

test("/version gives the build stamp", async () => {
  assert.deepEqual(await (await ask("/version", null)).json(), { version: "dev", commit: "dev" });
});
