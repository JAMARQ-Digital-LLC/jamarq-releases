// Publishing to the private feed, and withdrawing.
//
// In a platform's folder of the bucket:
//
//   latest                the manifest apps read, replaced last
//   <file>                each kept version's file
//   versions/<version>    each kept version's signed manifest
//   withdrawn/<version>   a marker: that version number is not used again
//
// Both functions change nothing unless `apply` is true.

import {
  MAX_FILE_BYTES,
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

export async function publish({
  store,
  signer,
  app,
  platform,
  version,
  file,
  notes = "",
  apply = false,
  now = new Date(),
  log = () => {},
}) {
  const at = paths(app, platform);
  assertVersion(version);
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
    log(`${app} ${version} for ${platform} is already published.`);
    return { published: false, already: true };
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
  log(
    `Publish ${app} ${version} for ${platform} to ${store.describe} (now ${live?.version ?? "nothing"}).`,
  );
  log(`  file ${fileName(app, platform, version)}, ${file.length} bytes, sha256 ${hash}`);
  if (old.length) log(`  then remove ${old.join(", ")}`);
  if (!apply) {
    log("Dry run: nothing was written or signed. Add --apply to publish.");
    return { published: false, dryRun: true };
  }
  if (!signer) {
    throw new Error("there is no signing key to publish with");
  }

  await store.put(at.file(version), file);
  await readBack(store, at.file(version), file.length, hash);

  const payload = payloadBytes({
    app,
    platform,
    version,
    size: file.length,
    sha256: hash,
    notes,
    published: now.toISOString().replace(/\.\d{3}/, ""),
  });
  const manifest = assemble(payload, await signer.sign(payload));
  openManifest(manifest, [signer.publicKey]);
  await store.put(at.manifest(version), manifest);
  await replaceLatest(store, at, manifest);

  for (const dropped of old) {
    await store.delete(at.manifest(dropped));
    await store.delete(at.file(dropped));
  }
  log(`Published ${app} ${version} for ${platform}.`);
  return { published: true, removed: old };
}

/** Puts the previous version's manifest back, or none when there was none. */
export async function withdraw({ store, app, platform, apply = false, log = () => {} }) {
  const at = paths(app, platform);
  const current = await store.get(at.latest);
  if (!current) {
    throw new Error(`nothing is published for ${app} on ${platform}`);
  }
  const { version } = peek(current);
  const previous = (await listed(store, at.versions)).find(
    (other) => compareVersions(other, version) < 0,
  );
  let manifest = null;
  if (previous) {
    manifest = await store.get(at.manifest(previous));
    const { size, sha256: hash } = peek(manifest);
    // Never point apps at a file that is not there.
    await readBack(store, at.file(previous), size, hash);
  }
  log(`Withdraw ${app} ${version} for ${platform} from ${store.describe}.`);
  log(
    `  the feed then offers ${previous ?? "nothing"}; copies already on ${version} wait for a higher one`,
  );
  if (!apply) {
    log("Dry run: nothing was changed. Add --apply to withdraw.");
    return { withdrawn: false, dryRun: true };
  }
  await store.put(at.marker(version), Buffer.from(`${version}\n`));
  if (manifest) {
    await replaceLatest(store, at, manifest);
  } else {
    await store.delete(at.latest);
  }
  await store.delete(at.manifest(version));
  await store.delete(at.file(version));
  log(`Withdrew ${app} ${version}.`);
  return { withdrawn: true, version, now: previous ?? null };
}
