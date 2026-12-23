// What signs a manifest. A signer is:
//
//   { publicKey: Buffer (32 raw bytes), sign(bytes): Promise<Buffer> (64 bytes),
//     canSignRelease(): Promise<boolean>,
//     signRelease(payloads): Promise<Buffer[]> (one signature each, one prompt) }
//
// The real one is the helper in ../signer, on the owner's Mac. The others are
// for tests and trials, with keys that no app trusts.

import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export function throwawaySigner(pair = generateKeyPairSync("ed25519")) {
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const signed = (bytes) => sign(null, bytes, pair.privateKey);
  return {
    publicKey,
    sign: async (bytes) => signed(bytes),
    canSignRelease: async () => true,
    signRelease: async (payloads) => payloads.map(signed),
  };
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
 * The signing helper built from ../signer. `sign` and `signRelease` each ask
 * for one fingerprint; `public` and `can` do not.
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
  return {
    publicKey,
    sign: async (bytes) => call("sign", bytes),
    // A helper built before `sign-release` refuses `can` with its usage.
    canSignRelease: async () => {
      try {
        execFileSync(helper, ["can", "sign-release"], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    },
    signRelease: async (payloads) => {
      const input = JSON.stringify(payloads.map((payload) => payload.toString("base64")));
      const out = call("sign-release", input);
      if (out.length !== 64 * payloads.length) {
        throw new Error("the signing helper gave the wrong number of signatures");
      }
      return payloads.map((_, index) => out.subarray(64 * index, 64 * (index + 1)));
    },
  };
}
