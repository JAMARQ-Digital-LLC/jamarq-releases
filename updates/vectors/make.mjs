// Rebuilds the test files both sides check: node updates/vectors/make.mjs
//
// The signing keys here are throwaway test keys, derived from public strings so
// that no key material is stored. No app trusts them.

import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assemble, payloadBytes, sha256 } from "../format.mjs";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function testKey(label) {
  const seed = Buffer.from(sha256(`jamarq update test key ${label}, not a secret`), "hex");
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
  const publicKey = createPublicKey(privateKey)
    .export({ format: "der", type: "spki" })
    .subarray(-32);
  return { publicKey, sign: (bytes) => sign(null, bytes, privateKey) };
}

export function vectors() {
  const main = testKey("main");
  const spare = testKey("spare");
  const stranger = testKey("stranger");
  const file = Buffer.from("PK a stand-in for an update file\n");
  const base = {
    app: "scratch-app",
    platform: "macos-aarch64",
    version: "0.92.0",
    size: file.length,
    sha256: sha256(file),
    notes: "Fixes the thing.\nAdds “quotes” and a second line.",
    published: "2027-01-05T12:00:00Z",
  };
  const signed = (fields, key = main) => {
    const payload = payloadBytes({ ...base, ...fields });
    return assemble(payload, key.sign(payload));
  };
  const good = signed({});
  const badSignature = Buffer.from(good);
  badSignature[0] = badSignature[0] === 0x30 ? 0x31 : 0x30;
  const altered = Buffer.from(good.toString("utf8").replace("0.92.0", "0.93.0"), "utf8");
  // Re-serialised: the same JSON, other bytes, the original signature.
  const newline = good.indexOf(0x0a) + 1;
  const reserialised = Buffer.concat([
    good.subarray(0, newline),
    Buffer.from(JSON.stringify(JSON.parse(good.subarray(newline).toString("utf8")))),
  ]);

  const files = {
    "file.bin": file,
    "good.manifest": good,
    "windows.manifest": signed({ platform: "windows-x86_64" }),
    "spare-key.manifest": signed({}, spare),
    "wrong-key.manifest": signed({}, stranger),
    "bad-signature.manifest": badSignature,
    "altered.manifest": altered,
    "reserialised.manifest": reserialised,
    "other-app.manifest": signed({ app: "other-app" }),
    "not-a-manifest.manifest": Buffer.from("<html>not found</html>\n"),
    "keys.txt": Buffer.from(
      `${main.publicKey.toString("hex")}\n${spare.publicKey.toString("hex")}\n`,
    ),
  };
  // file, the reading app's platform and version, and what it must conclude.
  const cases = [
    ["good.manifest", "macos-aarch64", "0.91.0", "available"],
    ["good.manifest", "macos-aarch64", "0.91.0+main.abc1234", "available"],
    ["good.manifest", "macos-aarch64", "0.92.0", "not_newer"],
    ["good.manifest", "macos-aarch64", "0.92.0+main.abc1234", "not_newer"],
    ["good.manifest", "macos-aarch64", "0.93.0", "not_newer"],
    ["good.manifest", "windows-x86_64", "0.91.0", "wrong_platform"],
    ["windows.manifest", "windows-x86_64", "0.91.0", "available"],
    ["spare-key.manifest", "macos-aarch64", "0.91.0", "available"],
    ["wrong-key.manifest", "macos-aarch64", "0.91.0", "signature_invalid"],
    ["bad-signature.manifest", "macos-aarch64", "0.91.0", "signature_invalid"],
    ["altered.manifest", "macos-aarch64", "0.91.0", "signature_invalid"],
    ["reserialised.manifest", "macos-aarch64", "0.91.0", "signature_invalid"],
    ["other-app.manifest", "macos-aarch64", "0.91.0", "wrong_app"],
    ["not-a-manifest.manifest", "macos-aarch64", "0.91.0", "manifest_invalid"],
  ];
  files["cases.tsv"] = Buffer.from(cases.map((row) => `${row.join("\t")}\n`).join(""));
  files.SHA256SUMS = Buffer.from(
    Object.keys(files)
      .sort()
      .map((name) => `${sha256(files[name])}  ${name}\n`)
      .join(""),
  );
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const [name, bytes] of Object.entries(vectors())) {
    writeFileSync(join(here, name), bytes);
  }
}
