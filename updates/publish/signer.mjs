// What signs a manifest. A signer is:
//
//   { publicKey: Buffer (32 raw bytes), sign(bytes): Promise<Buffer> (64 bytes) }
//
// The real signer, holding the update key on the owner's Mac, is not here yet.
// This one is for tests and trials, with a key that no app trusts.

import { generateKeyPairSync, sign } from "node:crypto";

export function throwawaySigner(pair = generateKeyPairSync("ed25519")) {
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { publicKey, sign: async (bytes) => sign(null, bytes, pair.privateKey) };
}
