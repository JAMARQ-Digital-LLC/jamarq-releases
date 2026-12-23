// Publishing to the private feed, withdrawing, and reading what is there.
//
// In a platform's folder of the bucket:
//
//   latest                the manifest apps read, replaced last
//   <file>                each kept version's file
//   versions/<version>    each kept version's signed manifest
//   withdrawn/<version>   a marker: that version number is not used again
//
// Publishing and withdrawing change nothing unless `apply` is true, and both
// check every platform they were given before changing any of them.

import {
  MAX_FILE_BYTES,
  MAX_MANIFEST_BYTES,
  PLATFORMS,
  assemble,
  assertApp,
  assertPlatform,
  assertVersion,
  compareVersions,
  fileName,
  openManifest,
  payloadBytes,
  sha256,
} from "../format.mjs";

export const KEEP = 5;

/** What a stored manifest says, without checking it: for the publisher's own bucket. */
const peek = (bytes) => JSON.parse(bytes.subarray(bytes.indexOf(0x0a) + 1).toString("utf8"));

const paths = (app, platform) => {
  assertApp(app);
  assertPlatform(platform);
  const prefix = `${app}/${platform}/`;
  return {
    latest: `${prefix}latest`,
    file: (version) => `${prefix}${fileName(app, platform, version)}`,
    manifest: (version) => `${prefix}versions/${version}`,
    marker: (version) => `${prefix}withdrawn/${version}`,
    versions: `${prefix}versions/`,
    withdrawn: `${prefix}withdrawn/`,
  };
};

/** The versions under `prefix`, highest first. */
const listed = async (store, prefix) =>
  (await store.list(prefix))
    .map((key) => key.slice(prefix.length))
    .sort((a, b) => compareVersions(b, a));

/** Stops unless the stored file is the one with this size and hash. */
async function readBack(store, key, size, hash) {
  const stored = await store.get(key);
  if (!stored || stored.length !== size || sha256(stored) !== hash) {
    throw new Error(`${key} did not read back as it was written; the feed is unchanged`);
  }
}

async function replaceLatest(store, at, manifest) {
  await store.put(at.latest, manifest);
  const stored = await store.get(at.latest);
  if (!stored?.equals(manifest)) {
    throw new Error(`${at.latest} did not read back as it was written: check the feed`);
  }
}

/** Stops unless there are one or two platforms, each named once. */
function onePerPlatform(platforms) {
  if (platforms.length < 1 || platforms.length > 2 || new Set(platforms).size < platforms.length) {
    throw new Error("give one or two platforms, each once");
  }
}

/** Everything about one platform's publish that only reads; throws if it would be refused. */
async function plan(store, { app, platform, version, file }) {
  const at = paths(app, platform);
  const { magic } = PLATFORMS[platform];
  if (
    file.length < 1 ||
    file.length > MAX_FILE_BYTES ||
    file.subarray(0, 2).toString("latin1") !== magic
  ) {
    throw new Error(`that is not a ${platform} update file`);
  }
  const hash = sha256(file);

  const current = await store.get(at.latest);
  const live = current && peek(current);
  const kept = await listed(store, at.versions);
  const gone = await listed(store, at.withdrawn);
  if (gone.includes(version)) {
    throw new Error(`${version} was withdrawn; publish a higher version`);
  }
  if (live?.version === version) {
    if (live.sha256 !== hash) {
      throw new Error(
        `${version} is already published with another file; publish a higher version`,
      );
    }
    return { platform, at, already: true };
  }
  const highest = [...kept, ...gone, ...(live ? [live.version] : [])].sort(compareVersions).at(-1);
  if (highest && compareVersions(version, highest) < 0) {
    throw new Error(`${version} is not newer than ${highest}`);
  }
  // A version's file never changes once a manifest has named it.
  const earlier = await store.get(at.manifest(version));
  if (earlier && peek(earlier).sha256 !== hash) {
    throw new Error(`${version} already has another file; publish a higher version`);
  }

  // A saved version above the one apps read never reached them: its publish
  // stopped part way. It goes, so that a withdraw cannot put it "back".
  const unseen = kept.filter(
    (other) => other !== version && (!live || compareVersions(other, live.version) > 0),
  );
  const old = [version, ...kept.filter((other) => other !== version && !unseen.includes(other))]
    .sort((a, b) => compareVersions(b, a))
    .slice(KEEP)
    .concat(unseen);
  return { platform, at, file, hash, now: live?.version ?? "nothing", old };
}

/** Which of these platforms' `latest` satisfies `test`, for a report after a failure. */
async function sorted(store, plans, test) {
  const sides = { yes: [], no: [], unknown: [] };
  for (const planned of plans) {
    const { platform, at } = planned;
    try {
      const current = await store.get(at.latest);
      sides[test(current && peek(current), planned) ? "yes" : "no"].push(platform);
    } catch {
      sides.unknown.push(platform);
    }
  }
  return sides;
}

/**
 * Publishes one version for one or two platforms. `files` is
 * `[{ platform, file }]`. Every file is uploaded and read back before anything
 * is signed, and every manifest is saved before any `latest` is replaced.
 * With `together`, one prompt signs them all (`signer.signRelease`); without
 * it there is one platform, signed by `signer.sign`, which an older helper has.
 */
async function publishFiles({
  store,
  signer,
  app,
  version,
  files,
  together,
  notes = "",
  apply = false,
  now = new Date(),
  log = () => {},
}) {
  assertVersion(version);
  onePerPlatform(files.map(({ platform }) => platform));
  const published = now.toISOString().replace(/\.\d{3}/, "");
  const plans = [];
  for (const { platform, file } of files) {
    try {
      const planned = await plan(store, { app, platform, version, file });
      if (!planned.already) {
        planned.payload = payloadBytes({
          app,
          platform,
          version,
          size: file.length,
          sha256: planned.hash,
          notes,
          published,
        });
        // The signature's line is 129 bytes.
        if (planned.payload.length + 129 > MAX_MANIFEST_BYTES) {
          throw new Error("the manifest is too long; shorten the notes");
        }
      }
      plans.push(planned);
    } catch (error) {
      if (files.length > 1) error.message = `${platform}: ${error.message}`;
      throw error;
    }
  }

  const waiting = plans.filter((planned) => !planned.already);
  for (const { platform, already, file, hash, now: live, old } of plans) {
    if (already) {
      log(`${app} ${version} for ${platform} is already published.`);
      continue;
    }
    log(`Publish ${app} ${version} for ${platform} to ${store.describe} (now ${live}).`);
    log(`  file ${fileName(app, platform, version)}, ${file.length} bytes, sha256 ${hash}`);
    if (old.length) log(`  then remove ${old.join(", ")}`);
  }
  if (!waiting.length) {
    return { published: false, already: true };
  }
  if (!apply) {
    log("Dry run: nothing was written or signed. Add --apply to publish.");
    return { published: false, dryRun: true };
  }
  if (!signer) {
    throw new Error("there is no signing key to publish with");
  }
  if (together && !(await signer.canSignRelease())) {
    throw new Error(
      'the signing helper is older than this command: rebuild it (updates/README.md, "The signing key") and run this again. Nothing was uploaded.',
    );
  }

  let cleaning = false;
  try {
    for (const { at, file, hash } of waiting) {
      await store.put(at.file(version), file);
      await readBack(store, at.file(version), file.length, hash);
    }
    const payloads = waiting.map((planned) => planned.payload);
    const signatures = together
      ? await signer.signRelease(payloads)
      : [await signer.sign(payloads[0])];
    for (const [index, planned] of waiting.entries()) {
      planned.manifest = assemble(planned.payload, signatures[index]);
      openManifest(planned.manifest, [signer.publicKey]);
    }
    for (const { at, manifest } of waiting) {
      await store.put(at.manifest(version), manifest);
    }
    for (const { at, manifest } of waiting) {
      await replaceLatest(store, at, manifest);
    }
    cleaning = true;
    for (const { at, old } of waiting) {
      for (const dropped of old) {
        await store.delete(at.manifest(dropped));
        await store.delete(at.file(dropped));
      }
    }
  } catch (error) {
    if (!together) throw error;
    const { yes, no, unknown } = await sorted(store, plans, (live) => live?.version === version);
    const said = [
      `Published now: ${yes.join(" and ") || "nothing"}.`,
      `Not published: ${no.join(" and ") || "nothing"}.`,
      ...(unknown.length ? [`Could not check: ${unknown.join(" and ")}.`] : []),
      cleaning
        ? "The release is out; only clearing old versions failed."
        : "Run the same command again to finish.",
    ];
    error.message = `${error.message}\n${said.join(" ")}`;
    throw error;
  }
  for (const { platform } of waiting) {
    log(`Published ${app} ${version} for ${platform}.`);
  }
  return {
    published: true,
    platforms: waiting.map(({ platform, old }) => ({ platform, removed: old })),
  };
}

/** One platform, one fingerprint. */
export async function publish({ platform, file, ...options }) {
  const result = await publishFiles({
    ...options,
    files: [{ platform, file }],
    together: false,
  });
  return result.published ? { published: true, removed: result.platforms[0].removed } : result;
}

/** One version for one or two platforms, one fingerprint. */
export async function publishRelease(options) {
  return publishFiles({ ...options, together: true });
}

/** The version a withdraw would put back: the highest kept below the live one. */
const previousOf = (kept, version) => kept.find((other) => compareVersions(other, version) < 0);

async function planWithdraw(store, app, platform) {
  const at = paths(app, platform);
  const current = await store.get(at.latest);
  if (!current) {
    throw new Error(`nothing is published for ${app} on ${platform}`);
  }
  const { version } = peek(current);
  const previous = previousOf(await listed(store, at.versions), version);
  let manifest = null;
  if (previous) {
    manifest = await store.get(at.manifest(previous));
    const { size, sha256: hash } = peek(manifest);
    // Never point apps at a file that is not there.
    await readBack(store, at.file(previous), size, hash);
  }
  return { platform, at, version, previous, manifest };
}

/**
 * Puts each platform's previous manifest back, or none when there was none.
 * Takes `platform`, or `platforms` for one or two.
 */
export async function withdraw({
  store,
  app,
  platform,
  platforms = [platform],
  apply = false,
  log = () => {},
}) {
  onePerPlatform(platforms);
  const plans = [];
  for (const one of platforms) {
    plans.push(await planWithdraw(store, app, one));
  }
  for (const { platform: one, version, previous } of plans) {
    log(`Withdraw ${app} ${version} for ${one} from ${store.describe}.`);
    log(
      `  the feed then offers ${previous ?? "nothing"}; copies already on ${version} wait for a higher one`,
    );
  }
  if (!apply) {
    log("Dry run: nothing was changed. Add --apply to withdraw.");
    return { withdrawn: false, dryRun: true };
  }
  for (const [index, { at, version, manifest }] of plans.entries()) {
    try {
      await store.put(at.marker(version), Buffer.from(`${version}\n`));
      if (manifest) {
        await replaceLatest(store, at, manifest);
      } else {
        await store.delete(at.latest);
      }
      await store.delete(at.manifest(version));
      await store.delete(at.file(version));
    } catch (error) {
      if (plans.length < 2) throw error;
      // Running the same command again would take a second version off a
      // platform that is already done, so say which to name.
      const rest = plans.slice(index);
      const now = await sorted(store, rest, (live, planned) => live?.version === planned.version);
      const done = [...plans.slice(0, index).map((other) => other.platform), ...now.no];
      const said = [
        `Withdrawn now: ${done.join(" and ") || "nothing"}.`,
        `Still offered: ${now.yes.join(" and ") || "nothing"}.`,
        ...(now.unknown.length ? [`Could not check: ${now.unknown.join(" and ")}.`] : []),
        now.yes.length
          ? `To finish, withdraw with only ${now.yes.map((one) => `--platform ${one}`).join(" ")}.`
          : "Do not run this again: check the feed with status.",
      ];
      error.message = `${error.message}\n${said.join(" ")}`;
      throw error;
    }
  }
  for (const { version, platform: one } of plans) {
    log(`Withdrew ${app} ${version}${plans.length > 1 ? ` for ${one}` : ""}.`);
  }
  const results = plans.map(({ platform: one, version, previous }) => ({
    platform: one,
    version,
    now: previous ?? null,
  }));
  return plans.length > 1
    ? { withdrawn: true, platforms: results }
    : { withdrawn: true, version: results[0].version, now: results[0].now };
}

/** What the feed offers for each platform. Only reads. */
export async function status({ store, app, platforms }) {
  onePerPlatform(platforms);
  const result = { app, platforms: {} };
  for (const platform of platforms) {
    const at = paths(app, platform);
    const current = await store.get(at.latest);
    const live = current && peek(current);
    // A saved version above the live one never reached the apps.
    const kept = live
      ? (await listed(store, at.versions)).filter(
          (other) => compareVersions(other, live.version) <= 0,
        )
      : [];
    result.platforms[platform] = {
      version: live?.version ?? null,
      published: live?.published ?? null,
      kept,
      withdrawTo: (live && previousOf(kept, live.version)) ?? null,
    };
  }
  return result;
}
