#!/usr/bin/env node
// The publish command for the private feed. See updates/README.md.
//
//   node updates/publish/cli.mjs publish --app <app> --platform <platform>
//     --version <x.y.z> --file <path> [--notes-file <path>] --store <store>
//     [--signer-helper <path> [--signer-key <file>]] [--trial-key <file>] [--apply]
//   node updates/publish/cli.mjs withdraw --app <app> --platform <platform>
//     --store <store> [--apply]
//
// <store> is "r2" or "dir:<folder>". Without --apply nothing changes.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { publish, withdraw } from "./publish.mjs";
import { helperSigner, throwawaySigner, trialSigner } from "./signer.mjs";
import { dirStore } from "./store-dir.mjs";
import { r2Store } from "./store-r2.mjs";

const R2_VARIABLES = [
  "JAMARQ_UPDATES_R2_ACCOUNT_ID",
  "JAMARQ_UPDATES_R2_ACCESS_KEY_ID",
  "JAMARQ_UPDATES_R2_SECRET_ACCESS_KEY",
];

function openStore(name, env) {
  if (name?.startsWith("dir:")) return dirStore(resolve(name.slice(4)));
  if (name !== "r2") throw new Error('--store must be "r2" or "dir:<folder>"');
  const missing = R2_VARIABLES.filter((variable) => !env[variable]);
  if (missing.length) throw new Error(`set ${missing.join(", ")}`);
  const [account, accessKeyId, secretAccessKey] = R2_VARIABLES.map((variable) => env[variable]);
  return r2Store({
    endpoint: `https://${account}.r2.cloudflarestorage.com`,
    bucket: "jamarq-updates",
    accessKeyId,
    secretAccessKey,
  });
}

export async function run(argv, { env = process.env, log = console.log } = {}) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      app: { type: "string" },
      platform: { type: "string" },
      version: { type: "string" },
      file: { type: "string" },
      "notes-file": { type: "string" },
      "trial-key": { type: "string" },
      "signer-helper": { type: "string" },
      "signer-key": { type: "string" },
      store: { type: "string" },
      apply: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["publish", "withdraw"].includes(command)) {
    throw new Error("say publish or withdraw; updates/README.md has the options");
  }
  const required = (name) => {
    if (!values[name]) throw new Error(`--${name} is required`);
    return values[name];
  };
  const [app, platform] = [required("app"), required("platform")];
  const store = openStore(required("store"), env);
  if (command === "withdraw") {
    return withdraw({ store, app, platform, apply: values.apply, log });
  }
  // The real feed is signed only through the helper. A folder is a trial, which
  // may use a key made for it.
  const trial = values.store.startsWith("dir:");
  const helper = values["signer-helper"];
  const keyFile = values["trial-key"];
  if (keyFile && (!trial || helper)) {
    throw new Error("--trial-key works only with a folder store, without --signer-helper");
  }
  if (values.apply && !trial && !helper) {
    throw new Error("publishing to the real feed needs the signing key: --signer-helper <path>");
  }
  let signer = null;
  if (values.apply) {
    if (helper) {
      signer = helperSigner(resolve(helper), values["signer-key"] && resolve(values["signer-key"]));
    } else {
      signer = keyFile ? trialSigner(resolve(keyFile)) : throwawaySigner();
      log(`Trial key (public, hex): ${signer.publicKey.toString("hex")}`);
    }
  }
  return publish({
    store,
    signer,
    app,
    platform,
    version: required("version"),
    file: readFileSync(required("file")),
    notes: values["notes-file"] ? readFileSync(values["notes-file"], "utf8").trim() : "",
    apply: values.apply,
    log,
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
}
