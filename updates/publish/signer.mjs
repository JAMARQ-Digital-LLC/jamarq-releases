// What signs a manifest. A signer is:
//
//   { publicKey: Buffer (32 raw bytes), sign(bytes): Promise<Buffer> (64 bytes) }
//
// The real one is the helper in ../signer, on the owner's Mac. The others are
// for tests and trials, with keys that no app trusts.

import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export function throwawaySigner(pair = generateKeyPairSync("ed25519")) {
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { publicKey, sign: async (bytes) => sign(null, bytes, pair.privateKey) };
}

/**
 * A throwaway signer kept in `path`, made on first use, so that a trial app
 * built to trust its public key can be given a second release.
 */
export function trialSigner(path) {
  try {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(path, privateKey.export({ format: "pem", type: "pkcs8" }), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const privateKey = createPrivateKey(readFileSync(path));
  return throwawaySigner({ privateKey, publicKey: createPublicKey(privateKey) });
}

/**
 * The signing helper built from ../signer. Each signature asks for a
 * fingerprint; reading the public key does not.
 */
export function helperSigner(helper, keyFile) {
  const call = (command, input) =>
    execFileSync(helper, [command, ...(keyFile ? ["--key", keyFile] : [])], {
      input,
      stdio: ["pipe", "pipe", "inherit"],
    });
  const publicKey = Buffer.from(call("public").toString("ascii").trim(), "hex");
  if (publicKey.length !== 32) {
    throw new Error("the signing helper gave no public key");
  }
  return { publicKey, sign: async (bytes) => call("sign", bytes) };
}
