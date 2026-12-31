#!/usr/bin/env node
// The publish command for the private feed. See updates/README.md.
//
//   node updates/publish/cli.mjs publish --app <app> --version <x.y.z>
//     --file <platform>=<path> [--file <platform>=<path>] [--notes-file <path>]
//     --store <store> [--signer-helper <path> [--signer-key <file>]]
//     [--trial-key <file>] [--contents <platform>=<folder>] [--apply]
//   node updates/publish/cli.mjs publish --app <app> --platform <platform>
//     --version <x.y.z> --file <path> ...            (one platform, as before)
//   node updates/publish/cli.mjs withdraw --app <app> --platform <platform>
//     [--platform <platform>] --store <store> [--apply]
//   node updates/publish/cli.mjs status --app <app> --platform <platform>
//     [--platform <platform>] --store <store> [--json]
//
// <store> is "r2" or "dir:<folder>". Without --apply nothing changes.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { publish, publishRelease, status, withdraw } from "./publish.mjs";
import { scanForSecrets } from "./scan.mjs";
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

/** The `<platform>=<path>` values of `--file` or `--contents`. */
function perPlatform(values, option = "--file") {
  return values.map((value) => {
    const split = value.indexOf("=");
    if (split < 1 || split === value.length - 1) {
      throw new Error(
        option === "--file"
          ? "--file needs <platform>=<path>, or name one with --platform"
          : `${option} needs <platform>=<path>`,
      );
    }
    return { platform: value.slice(0, split), path: value.slice(split + 1) };
  });
}

export async function run(
  argv,
  { env = process.env, log = console.log, scan = scanForSecrets } = {},
) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      app: { type: "string" },
      platform: { type: "string", multiple: true },
      version: { type: "string" },
      file: { type: "string", multiple: true },
      contents: { type: "string", multiple: true },
      "notes-file": { type: "string" },
      "trial-key": { type: "string" },
      "signer-helper": { type: "string" },
      "signer-key": { type: "string" },
      store: { type: "string" },
      apply: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !["publish", "withdraw", "status"].includes(command)) {
    throw new Error("say publish, withdraw or status; updates/README.md has the options");
  }
  const required = (name) => {
    if (!values[name]) throw new Error(`--${name} is required`);
    return values[name];
  };
  const app = required("app");
  // `--platform` with `publish` is the one-platform form; without it, each
  // `--file` names its own.
  const single = command !== "publish" || values.platform !== undefined;
  const platforms = single ? required("platform") : [];
  const store = openStore(required("store"), env);
  if (command === "withdraw") {
    return withdraw({ store, app, platforms, apply: values.apply, log });
  }
  if (command === "status") {
    const result = await status({ store, app, platforms });
    if (values.json) {
      log(JSON.stringify(result));
    } else {
      for (const [platform, at] of Object.entries(result.platforms)) {
        log(
          at.version
            ? `${app} for ${platform}: ${at.version}, published ${at.published}; kept ${at.kept.join(", ")}; a withdraw goes back to ${at.withdrawTo ?? "nothing"}`
            : `${app} for ${platform}: nothing is published`,
        );
      }
    }
    return result;
  }
  if (single && (platforms.length !== 1 || values.file?.length > 1)) {
    throw new Error(
      "with --platform, publish takes one platform and one file; for a release, give --file <platform>=<path> for each",
    );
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
  const version = required("version");
  const read = (path) => readFileSync(path);
  const files = single
    ? [{ platform: platforms[0], path: required("file")[0] }]
    : perPlatform(required("file"));
  // A dry run scans too, so a secret is found before anybody is asked to sign.
  const contents = perPlatform(values.contents ?? [], "--contents");
  for (const { platform } of contents) {
    if (!files.some((file) => file.platform === platform)) {
      throw new Error(`--contents names ${platform}, which has no --file`);
    }
  }
  for (const { platform, path } of files) {
    const folder = contents.find((given) => given.platform === platform)?.path;
    await scan(
      { platform, path: resolve(path), contents: folder && resolve(folder) },
      { env, log },
    );
  }
  const options = {
    store,
    signer,
    app,
    version,
    notes: values["notes-file"] ? readFileSync(values["notes-file"], "utf8").trim() : "",
    apply: values.apply,
    log,
  };
  return single
    ? publish({ ...options, platform: files[0].platform, file: read(files[0].path) })
    : publishRelease({
        ...options,
        files: files.map(({ platform, path }) => ({ platform, file: read(path) })),
      });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`error: ${error.message}`);
    process.exit(1);
  });
}
