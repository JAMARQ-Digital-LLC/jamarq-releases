/**
 * The pnpm half of the osv gate (`scripts/osv-gate.mjs`): which package versions
 * in a pnpm-lock.yaml (v9) ship, and which are reached only from
 * `devDependencies`. Copy it with the gate; `node scripts/osv-gate.mjs
 * --self-test` runs the checks at the bottom of this file.
 */

const unquote = (text) => text.trim().replace(/^'(.*)'$/u, '$1').replace(/^"(.*)"$/u, '$1');

/**
 * `name@version(peers)` -> [name, version]; the name may be scoped. The
 * version is everything after the name's own `@`, so a reference that itself
 * holds an `@` (`file:vendor/@scope-kit-1.0.0.tgz`) stays whole.
 */
export function splitPnpmKey(key) {
  const bare = key.split('(')[0];
  const at = bare.indexOf('@', bare.startsWith('@') ? 1 : 0);
  if (at <= 0) return null;
  return [bare.slice(0, at), bare.slice(at + 1)];
}

/**
 * Every registry package a pnpm lockfile lists, as `name@version`, across all of
 * its YAML documents: pnpm writes its own packages as a first document and the
 * project's as a second. Bundled files, git and URL packages are left out, since
 * osv-scanner may not list them.
 */
export function pnpmLockedPackages(text) {
  const locked = new Set();
  let section = null;
  for (const line of text.split(/\r?\n/u)) {
    if (/^\S/u.test(line)) section = line.replace(/:.*$/u, '');
    const key = section === 'packages' && /^ {2}(\S.*?):(?: \{\})?$/u.exec(line);
    const parts = key && splitPnpmKey(unquote(key[1]));
    if (parts && !parts[1].includes(':')) locked.add(`${parts[0]}@${parts[1]}`);
  }
  return locked;
}

/** A reference that names its own package (`real@1.0.0`, `@scope/real@1.0.0`): an alias. */
const ALIAS_REFERENCE = /^(?:@[^/@:]+\/)?[^@/:]+@/u;

/**
 * Reads the parts of a pnpm v9 lockfile the walk needs: each importer's
 * dependency groups, and each snapshot's dependencies. pnpm writes the file
 * itself, in a fixed two-space layout, so this reads it by indentation rather
 * than carrying a YAML parser. Anything else (another lockfile version, a line
 * it does not expect) returns null, which counts as production.
 */
export function parsePnpmLock(text) {
  const lines = text.split(/\r?\n/u);
  if (!lines.some((line) => /^lockfileVersion: '?9\./u.test(line))) return null;
  const importers = new Map();
  const snapshots = new Map();
  let section = null;
  let owner = null;
  let group = null;
  let dependency = null;
  for (const line of lines) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const body = line.trim();
    if (indent === 0) {
      section = body.replace(/:.*$/u, '');
      owner = group = dependency = null;
      continue;
    }
    if (section !== 'importers' && section !== 'snapshots') continue;
    // The key ends at `: ` or a closing `:`, not the first colon: a git or
    // file reference in an unquoted key carries colons of its own.
    const plainColon = body.endsWith(':') && !body.includes(': ') ? body.length - 1 : body.indexOf(': ');
    const colon = /^['"]/u.test(body) ? body.indexOf(`${body[0]}:`, 1) + 1 : plainColon;
    if (colon <= 0) {
      if (section === 'snapshots' && body.startsWith('- ')) continue; // transitivePeerDependencies list
      return null;
    }
    const key = unquote(body.slice(0, colon));
    const value = unquote(body.slice(colon + 1));
    const table = section === 'importers' ? importers : snapshots;
    if (indent === 2) {
      owner = key;
      group = dependency = null;
      table.set(owner, { dependencies: [], optionalDependencies: [], devDependencies: [] });
    } else if (indent === 4) {
      group = key;
      dependency = null;
    } else if (indent === 6 && owner && group in (table.get(owner) || {})) {
      if (section === 'snapshots') table.get(owner)[group].push([key, value]);
      else dependency = key;
    } else if (indent === 8 && section === 'importers' && dependency && key === 'version') {
      table.get(owner)[group].push([dependency, value]);
      dependency = null;
    }
  }
  return { importers, snapshots };
}

/**
 * The snapshot keys a `name: reference` pair points at: none for a workspace
 * `link:` (every importer is a root of the walk, so a link needs no following),
 * null when the lockfile lists no such snapshot.
 */
function snapshotKeys(name, reference, snapshots) {
  if (reference.startsWith('link:')) return [];
  // An alias (`alias: real@1.0.0`) names its own package; otherwise the key is
  // name@reference, including for a `file:` or git reference that holds an `@`.
  const primary = ALIAS_REFERENCE.test(reference) ? reference : `${name}@${reference}`;
  // Unsure of the shape, follow every candidate the lockfile has: a key
  // followed needlessly can only make more ship, never less.
  const listed = [primary, reference, `${name}@${reference}`].filter((key) => snapshots.has(key));
  return listed.length > 0 ? [...new Set(listed)] : null;
}

/**
 * Every `name@version` that ships: reached from any importer's production
 * groups. Null when a production reference leads nowhere, since the walk then
 * cannot prove anything is dev-only.
 */
export function pnpmShipped(lock) {
  const shipped = new Set();
  const seen = new Set();
  const queue = [];
  let whole = true;
  const enqueue = (pairs) => {
    for (const [name, reference] of pairs) {
      const keys = snapshotKeys(name, reference, lock.snapshots);
      if (!keys) whole = false;
      for (const key of keys || []) {
        if (!seen.has(key)) {
          seen.add(key);
          queue.push(key);
        }
      }
    }
  };
  for (const groups of lock.importers.values()) enqueue([...groups.dependencies, ...groups.optionalDependencies]);
  while (queue.length > 0) {
    const key = queue.shift();
    const parts = splitPnpmKey(key);
    if (parts) shipped.add(`${parts[0]}@${parts[1]}`);
    const snapshot = lock.snapshots.get(key);
    if (snapshot) enqueue([...snapshot.dependencies, ...snapshot.optionalDependencies]);
  }
  return whole ? shipped : null;
}

export function pnpmDevOnly(lock, name, version) {
  const id = `${name}@${version}`;
  const listed = [...lock.snapshots.keys()].some((key) => {
    const parts = splitPnpmKey(key);
    return parts && `${parts[0]}@${parts[1]}` === id;
  });
  // Not in the lockfile at all, or shipped by at least one path: blocking.
  if (!listed) return false;
  if (lock.shipped === undefined) lock.shipped = pnpmShipped(lock);
  return lock.shipped !== null && !lock.shipped.has(id);
}

/** `--self-test`: the pnpm walk, on a fixture with every shape the walk handles. */
export function selfTest() {
  const fixture = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      '@app/ui':
        specifier: workspace:*
        version: link:packages/ui
      shipped-alias:
        specifier: npm:real-name@1.0.0
        version: real-name@1.0.0
      scoped-alias:
        specifier: npm:@real/scoped@2.0.0
        version: '@real/scoped@2.0.0'
      '@jamarq/kit':
        specifier: file:vendor/@jamarq-kit-0.16.4.tgz
        version: file:vendor/@jamarq-kit-0.16.4.tgz
      git-dep:
        specifier: git+ssh://git@github.com/o/git-dep.git#abc
        version: git+ssh://git@github.com/o/git-dep.git#abc
    optionalDependencies:
      optional-thing:
        specifier: ^2.0.0
        version: 2.0.0
    devDependencies:
      vite:
        specifier: ^8.0.0
        version: 8.0.0(@types/node@25.0.0)
      both-ways:
        specifier: 1.0.0
        version: 1.0.0
  packages/ui:
    dependencies:
      '@scope/lib':
        specifier: ^3.0.0
        version: 3.0.0(react@19.0.0)
    devDependencies:
      ui-tool:
        specifier: 1.0.0
        version: 1.0.0
packages:
  picomatch@4.0.7:
    resolution: {integrity: sha512-x}
snapshots:
  '@jamarq/kit@file:vendor/@jamarq-kit-0.16.4.tgz':
    dependencies:
      kit-dep: 1.0.0
  '@real/scoped@2.0.0': {}
  git-dep@git+ssh://git@github.com/o/git-dep.git#abc:
    dependencies:
      git-child: 1.0.0
  git-child@1.0.0: {}
  kit-dep@1.0.0:
    dependencies:
      picomatch: 4.0.8
  picomatch@4.0.8: {}
  '@scope/lib@3.0.0(react@19.0.0)':
    dependencies:
      both-ways: 1.0.0
      deep: 5.0.0
    transitivePeerDependencies:
      - supports-color
  '@types/node@25.0.0': {}
  both-ways@1.0.0: {}
  deep@5.0.0: {}
  optional-thing@2.0.0: {}
  picomatch@4.0.7: {}
  real-name@1.0.0: {}
  ui-tool@1.0.0:
    dependencies:
      picomatch: 4.0.7
  vite@8.0.0(@types/node@25.0.0):
    dependencies:
      picomatch: 4.0.7
    optionalDependencies:
      fsevents: 2.3.3
`;
  const lock = parsePnpmLock(fixture);
  const checks = [
    [lock !== null, 'a v9 lockfile parses'],
    [pnpmDevOnly(lock, 'picomatch', '4.0.7'), 'reached only from devDependencies (two importers) is dev-only'],
    [!pnpmDevOnly(lock, '@scope/lib', '3.0.0'), 'a scoped dependency of a linked workspace package ships'],
    [!pnpmDevOnly(lock, 'deep', '5.0.0'), 'a transitive production dependency ships'],
    [!pnpmDevOnly(lock, 'both-ways', '1.0.0'), 'dev in one place and production in another ships'],
    [!pnpmDevOnly(lock, 'real-name', '1.0.0'), 'an aliased production dependency ships'],
    [!pnpmDevOnly(lock, 'optional-thing', '2.0.0'), 'an optional dependency ships'],
    [!pnpmDevOnly(lock, '@real/scoped', '2.0.0'), 'a scoped aliased production dependency ships'],
    [!pnpmDevOnly(lock, 'kit-dep', '1.0.0'), 'a dependency of a scoped file: tarball ships'],
    [!pnpmDevOnly(lock, 'picomatch', '4.0.8'), 'a transitive dependency of a file: tarball ships'],
    [!pnpmDevOnly(lock, 'git-child', '1.0.0'), 'a dependency of a git reference holding an @ ships'],
    [JSON.stringify(splitPnpmKey('@jamarq/kit@file:vendor/@jamarq-kit-0.16.4.tgz')) === '["@jamarq/kit","file:vendor/@jamarq-kit-0.16.4.tgz"]', 'a key split at the name, not the last @'],
    [!pnpmDevOnly(lock, 'picomatch', '9.9.9'), 'a version the lockfile does not list blocks'],
    [!pnpmDevOnly(lock, 'not-listed', '1.0.0'), 'a package the lockfile does not list blocks'],
    [parsePnpmLock(fixture.replace("'9.0'", "'6.0'")) === null, 'another lockfile version is not parsed'],
    [parsePnpmLock(`${fixture}\nimporters:\n  .:\n    weird line\n`) === null, 'an unexpected line is not parsed'],
  ];
  const lost = parsePnpmLock(fixture.replace("version: 2.0.0\n    devDependencies", "version: 2.0.1\n    devDependencies"));
  const patched = parsePnpmLock("lockfileVersion: '9.0'\nimporters:\n  .:\n    dependencies:\n      parent:\n        version: patch:parent@1.0.0#p.diff\nsnapshots:\n  \"parent@patch:parent@1.0.0#p.diff\":\n    optionalDependencies:\n      child: 1.0.0\n  child@1.0.0: {}\n");
  checks.push(
    [lost !== null && !pnpmDevOnly(lost, 'picomatch', '4.0.7'), 'nothing is dev-only when a production reference leads nowhere'],
    [patched !== null && !pnpmDevOnly(patched, 'child', '1.0.0'), 'a dependency of a patched package in a double-quoted key ships'],
  );
  const twoPart = `---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    packageManagerDependencies:\n      pnpm:\n        specifier: 12.0.0\n        version: 12.0.0\npackages:\n  pnpm@12.0.0:\n    resolution: {integrity: sha512-x}\nsnapshots:\n  pnpm@12.0.0: {}\n---\n${fixture}`;
  const both = parsePnpmLock(twoPart);
  checks.push(
    [both !== null && !pnpmDevOnly(both, 'deep', '5.0.0'), 'a production dependency in the second document ships'],
    [both !== null && pnpmDevOnly(both, 'picomatch', '4.0.7'), 'a dev-only dependency in the second document is dev-only'],
    [[...pnpmLockedPackages(twoPart)].join() === 'pnpm@12.0.0,picomatch@4.0.7', 'the packages of both documents are listed'],
    [pnpmLockedPackages("packages:\n  '@jamarq/kit@file:vendor/kit.tgz':\n    resolution: {}\n").size === 0, 'a bundled file is not a registry package'],
  );
  const failed = checks.filter(([ok]) => !ok);
  for (const [, label] of failed) process.stderr.write(`self-test failed: ${label}\n`);
  if (failed.length > 0) process.exit(1);
  process.stdout.write(`osv-gate self-test: ${checks.length} checks passed.\n`);
}
