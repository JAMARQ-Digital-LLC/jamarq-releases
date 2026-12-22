// What signs a manifest. A signer is:
//
//   { publicKey: Buffer (32 raw bytes), sign(bytes): Promise<Buffer> (64 bytes) }
//
// The real signer, holding the update key on the owner's Mac, is not here yet.
// This one is for tests and trials, with a key that no app trusts.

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
