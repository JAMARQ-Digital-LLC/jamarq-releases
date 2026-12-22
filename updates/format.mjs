// The manifest format in FORMAT.md, for the publish command and its tests.

import { createHash, createPublicKey, verify } from "node:crypto";

export const PLATFORMS = {
  "macos-aarch64": { suffix: "macos-aarch64.app.zip", magic: "PK" },
  "windows-x86_64": { suffix: "windows-x86_64-setup.exe", magic: "MZ" },
};

export const MAX_MANIFEST_BYTES = 65536;
export const MAX_FILE_BYTES = 2147483648;

const APP = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const SHA256 = /^[0-9a-f]{64}$/;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function assertApp(app) {
  if (typeof app !== "string" || !APP.test(app)) {
    throw new Error(`not an app name: ${JSON.stringify(app)}`);
  }
}

export function assertPlatform(platform) {
  if (!Object.hasOwn(PLATFORMS, platform)) {
    throw new Error(
      `platform must be one of ${Object.keys(PLATFORMS).join(", ")}, got ${JSON.stringify(platform)}`,
    );
  }
}

export const isVersion = (version) => typeof version === "string" && VERSION.test(version);

export function assertVersion(version) {
  if (!isVersion(version)) {
    throw new Error(`version must be MAJOR.MINOR.PATCH, got ${JSON.stringify(version)}`);
  }
}

export function compareVersions(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }
  return 0;
}

export function fileName(app, platform, version) {
  assertApp(app);
  assertPlatform(platform);
  assertVersion(version);
  return `${app}-${version}-${PLATFORMS[platform].suffix}`;
}

/** The bytes that get signed. */
export function payloadBytes({ app, platform, version, size, sha256: hash, notes, published }) {
  assertApp(app);
  assertPlatform(platform);
  assertVersion(version);
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_FILE_BYTES) {
    throw new Error(`the file size is out of range: ${size}`);
  }
  if (!SHA256.test(hash)) {
    throw new Error("sha256 must be 64 lowercase hex digits");
  }
  const payload = { format: 1, app, platform, version, size, sha256: hash, notes, published };
  return Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

/** A manifest from its payload bytes and their 64-byte signature. */
export function assemble(payload, signature) {
  if (signature.length !== 64) {
    throw new Error("an Ed25519 signature is 64 bytes");
  }
  const bytes = Buffer.concat([
    Buffer.from(`${Buffer.from(signature).toString("hex")}\n`, "ascii"),
    payload,
  ]);
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw new Error("the manifest is too long; shorten the notes");
  }
  return bytes;
}

// The DER prefix that turns a raw Ed25519 public key into one Node reads.
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/**
 * The payload of a manifest signed by one of `publicKeys` (raw 32-byte keys).
 * Throws with a `code` otherwise.
 */
export function openManifest(bytes, publicKeys) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const end = bytes.indexOf(0x0a);
  const line = bytes.subarray(0, Math.max(end, 0)).toString("latin1");
  if (bytes.length > MAX_MANIFEST_BYTES || !/^[0-9a-f]{128}$/.test(line)) {
    throw fail("manifest_invalid", "not a manifest");
  }
  const payload = bytes.subarray(end + 1);
  const signature = Buffer.from(line, "hex");
  const signed = publicKeys.some((key) =>
    verify(
      null,
      payload,
      createPublicKey({ key: Buffer.concat([SPKI_PREFIX, key]), format: "der", type: "spki" }),
      signature,
    ),
  );
  if (!signed) {
    throw fail("signature_invalid", "the manifest's signature does not check out");
  }
  let data;
  try {
    data = JSON.parse(payload.toString("utf8"));
    if (data.format !== 1 || typeof data.notes !== "string" || typeof data.published !== "string") {
      throw new Error("not format 1");
    }
    payloadBytes(data);
  } catch (error) {
    throw fail("manifest_invalid", `the manifest can't be used: ${error.message}`);
  }
  return data;
}
