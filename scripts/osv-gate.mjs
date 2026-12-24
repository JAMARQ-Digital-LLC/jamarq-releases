#!/usr/bin/env node
/**
 * The security gate: osv-scanner, with dev-only findings reported rather than blocking.
 *
 * Why this exists. On 2026-09-30 three advisories against `brace-expansion` and two
 * against `fast-uri` were published overnight. Both are dev-only, transitive through
 * eslint and stylelint, and every repository's gate was blocking -- so fifteen
 * repositories went red at once, none of which had changed, and a fix to a client
 * site's contact email could not merge because of a glob parser in a linter.
 *
 * A denial of service in a linter's argument parser is not a risk to a deployed
 * website. It runs on our own machines, on our own source, at our own invitation.
 * Treating it as a deploy blocker turns every publication by a security researcher
 * into a fleet-wide outage, and an outage nobody can act on teaches people to
 * dismiss the gate -- which is the failure that actually costs something.
 *
 * So: production dependencies still block. Dev dependencies are printed, with their
 * severities and their fixed versions, and do not fail the build. Nothing is hidden.
 *
 * **Unknown counts as production.** An ecosystem with no dev/production distinction
 * (composer, cargo), a lockfile this cannot parse, a package the lockfile does not
 * mention -- all block. A gate that guesses in its own favour is not a gate.
 *
 * And a scanner that failed is not a scanner that found nothing. osv-scanner exits
 * 0 clean, 1 with findings, and anything else on its own error -- 127 for a lockfile
 * it cannot read, for instance. Only 0 and 1 are answers; the rest stop the build.
 * The first draft of this file ignored the exit code, so a corrupt lockfile scanned
 * to an empty result set and passed.
 *
 * Usage, from a repository root:
 *
 *   node scripts/osv-gate.mjs                      # a recursive scan of the checkout
 *   node scripts/osv-gate.mjs -- <osv-scanner arguments>
 *   node scripts/osv-gate.mjs --strict             # dev findings block too, as before
 *   node scripts/osv-gate.mjs --self-test          # checks the pnpm dev-only walk
 *
 * **Arguments after `--` replace the default scan, rather than adding to it.**
 * The fleet's gates are not uniform -- a survey on 2026-10-04 found fifteen
 * distinct shapes across thirty-one repositories. Many pass
 * `--config ./osv-scanner.toml`, which is where their documented, expiring
 * advisory exceptions live, and several name `--lockfile` paths explicitly for a
 * Cargo or pnpm tree the recursive scan would read differently. Imposing this
 * file's own arguments on them would silently drop those exceptions and start
 * failing builds on advisories somebody already decided about. So a repository
 * whose gate has a shape keeps it, and only the dev/production judgement is new.
 *
 * **Dev-only means nothing shipped reaches it.** npm lockfiles say so themselves
 * (`dev: true`). pnpm lockfiles (v9) do not, so the gate walks them: from every
 * workspace importer's `dependencies` and `optionalDependencies`, through
 * `snapshots` (every importer is a root, so workspace `link:`s need no
 * following). A package version reached by that walk ships; one reached only
 * from `devDependencies` is dev-only. Until 2026-11-17 the gate read npm
 * lockfiles only, so every advisory in a pnpm repo's build tooling blocked as if
 * it shipped (picomatch GHSA-fc5q-39xc-vjpf, through Vite, blocked twelve repos
 * at once). The walk is in `scripts/osv-gate-pnpm.mjs`; copy both files together.
 *
 * **A folder scan also names the lockfiles git lists.** osv-scanner obeys the
 * `.gitignore` of every enclosing repository, so in a worktree under a main
 * checkout's ignored `.claude/` it read nothing, and `--allow-no-lockfiles` made
 * that a pass (found 2026-12-15, fixed 2026-12-21). `--no-ignore` would read
 * `target`, `node_modules` and nested worktrees too, so instead the gate asks git
 * for this checkout's lockfiles, drops the ones the scan's own folders and
 * exclusions leave out, and hands the rest over by name: osv-scanner must read a
 * named file or fail. It refuses to mix named files with a folder walk, so there
 * are two runs, joined by lockfile. A scan that names only lockfiles runs once.
 *
 * **Every package in a pnpm lockfile must have been read.** pnpm writes the file as
 * two YAML documents, its own packages first and the project's second, and
 * osv-scanner 2.5.1 reported only the first, so CI passed lockfiles with known
 * advisories (found 2026-12-23). The gate asks the scanner to list every package it
 * read and fails when a registry package in the lockfile is not among them.
 *
 * Exits 1 when anything blocking is found, 2 when the scan proves nothing (the
 * scanner failed, read none of the lockfiles this checkout has, or read only part
 * of a pnpm lockfile), 0 otherwise.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parsePnpmLock, pnpmDevOnly, pnpmLockedPackages, selfTest } from './osv-gate-pnpm.mjs';

/** npm lockfiles mark a package `dev` when nothing shipped depends on it. */
const lockCache = new Map();

function cached(lockPath, parse) {
  if (!lockCache.has(lockPath)) {
    try {
      lockCache.set(lockPath, parse(fs.readFileSync(lockPath, 'utf8')));
    } catch {
      lockCache.set(lockPath, null);
    }
  }
  return lockCache.get(lockPath);
}

export function npmDevOnly(lock, name, version) {
  const entries = Object.entries(lock.packages || {}).filter(([, info]) => info.version === version);
  const byFolder = entries.filter(([where]) => where.split('node_modules/').pop() === name);
  // An alias installs a package under another folder name (`node_modules/alias`
  // with `name: real`), so an entry counts when either its folder or its own
  // `name` is the package. The folder match must still exist: that keeps a
  // package this used to call shipped from ever turning dev-only.
  const matches = entries.filter(([where, info]) => where.split('node_modules/').pop() === name || info.name === name);

  // Not in the lockfile at all, or shipped by at least one path: blocking.
  return byFolder.length > 0 && matches.every(([, info]) => info.dev === true);
}

function npmSelfTest() {
  const lock = {
    packages: {
      '': { name: 'app' },
      'node_modules/real': { version: '1.0.0', dev: true },
      'node_modules/shipped-alias': { name: 'real', version: '1.0.0' },
      'node_modules/tool': { version: '2.0.0', dev: true },
      'node_modules/dev-alias': { name: 'only-dev', version: '3.0.0', dev: true },
      'node_modules/only-dev': { version: '3.0.0', dev: true },
    },
  };
  const checks = [
    [!npmDevOnly(lock, 'real', '1.0.0'), 'a dev entry with a shipped alias of the same version ships'],
    [npmDevOnly(lock, 'tool', '2.0.0'), 'a dev-only entry is dev-only'],
    [npmDevOnly(lock, 'only-dev', '3.0.0'), 'a dev entry with a dev alias is dev-only'],
    [!npmDevOnly(lock, 'missing', '1.0.0'), 'a package the lockfile does not list blocks'],
  ];
  // Silent on success: the pnpm self-test prints the one "checks passed" line
  // that scripts/test-unix.sh looks for.
  const failed = checks.filter(([ok]) => !ok);
  for (const [, label] of failed) process.stderr.write(`self-test failed: ${label}\n`);
  if (failed.length > 0) process.exit(1);
}

function devOnly(lockPath, name, version) {
  if (lockPath.endsWith('package-lock.json')) {
    const lock = cached(lockPath, JSON.parse);
    return lock !== null && npmDevOnly(lock, name, version);
  }
  if (lockPath.endsWith('pnpm-lock.yaml')) {
    const lock = cached(lockPath, parsePnpmLock);
    return lock !== null && pnpmDevOnly(lock, name, version);
  }
  return false;
}

/** osv-scanner's flags that take their value as the next argument. */
const VALUE_FLAGS = new Set([
  '--lockfile', '-L', '--sbom', '-S', '--config', '--format', '-f', '--output', '--output-file', '--verbosity',
  '--experimental-exclude', '--x-exclude', '--data-source', '--maven-registry', '--port', '--call-analysis',
  '--no-call-analysis', '--experimental-plugins', '--x-plugins', '--experimental-disable-plugins', '--x-disable-plugins',
]);
const NAMED_FLAGS = new Set(['--lockfile', '-L', '--sbom', '-S']);
const EXCLUDE_FLAGS = new Set(['--experimental-exclude', '--x-exclude']);

/** Lockfiles osv-scanner reads by name. The folder walk still finds any other kind. */
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'Cargo.lock',
  'composer.lock', 'Gemfile.lock', 'go.mod', 'uv.lock', 'poetry.lock', 'pdm.lock', 'Pipfile.lock',
  'requirements.txt', 'pubspec.lock', 'mix.lock', 'gradle.lockfile', 'packages.lock.json',
]);

/** Splits a scan's arguments into its named files, exclusions, folders and everything else. */
export function readScan(args) {
  const scan = { named: [], excludes: [], folders: [], rest: [], recursive: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const flag = arg.split('=')[0];
    const words = VALUE_FLAGS.has(arg) ? [arg, args[(i += 1)]] : [arg];
    if (NAMED_FLAGS.has(flag)) scan.named.push(...words);
    else if (EXCLUDE_FLAGS.has(flag)) scan.excludes.push(words[1] ?? arg.slice(flag.length + 1));
    else if (arg === '--recursive' || arg === '-r') scan.recursive = true;
    else if (arg.startsWith('-') || (i < 2 && (arg === 'scan' || arg === 'source'))) scan.rest.push(...words);
    else scan.folders.push(arg);
  }
  return scan;
}

const plain = (dir) => path.posix.normalize(dir.replaceAll(path.sep, '/')).replace(/\/$/, '');
const under = (file, dir) => dir === '.' || file === dir || file.startsWith(`${dir}/`);

/**
 * The listed lockfiles a folder scan is meant to read. Exclusions are relative to
 * the working directory, as osv-scanner has them; a `g:` or `r:` pattern is not
 * applied here, which can only scan more.
 */
export function lockfilesFor(scan, listed) {
  const folders = scan.folders.map((dir) => plain(path.isAbsolute(dir) ? path.relative(process.cwd(), dir) || '.' : dir));
  const excludes = scan.excludes.map(plain);
  return listed.filter(
    (file) =>
      !excludes.some((dir) => under(file, dir)) &&
      folders.some((dir) => (scan.recursive ? under(file, dir) : path.posix.dirname(file) === dir))
  );
}

/**
 * Every lockfile in this checkout that is tracked, or new and not ignored; null
 * when git cannot say. Git stops at a nested worktree, so its files are not listed.
 */
function listedLockfiles() {
  const run = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.error || run.status !== 0) return null;
  return [...new Set(run.stdout.split('\0'))].filter((file) => LOCKFILES.has(path.posix.basename(file)) && fs.existsSync(file));
}

function scanAll(args) {
  const scan = readScan(args);
  const strictArgs = args.filter((arg) => arg !== '--allow-no-lockfiles');
  // Only named files: osv-scanner reads each or fails.
  if (scan.folders.length === 0) return { results: runScanner(strictArgs), note: 'Scanned the lockfiles named in the arguments.' };

  const listed = listedLockfiles();
  if (listed === null) {
    // Nothing to check the walk against, so finding no lockfile has to fail.
    return { results: runScanner(strictArgs), note: 'Git could not list this checkout, so only the folder walk was scanned.' };
  }

  const files = lockfilesFor(scan, listed);
  if (files.length === 0 && listed.length > 0 && scan.named.length === 0) {
    process.stderr.write(`Nothing was scanned: this checkout has lockfiles, and the scan's folders and exclusions leave out all of them:\n`);
    for (const file of listed) process.stderr.write(`  ${file}\n`);
    process.exit(2);
  }

  const rest = scan.rest.filter((arg) => arg !== '--allow-no-lockfiles');
  const named = [...scan.named, ...files.flatMap((file) => ['--lockfile', file])];
  const byFile = new Map();
  const add = (results) => {
    for (const result of results) byFile.set(result.source?.path || Symbol('unnamed'), result);
  };
  if (named.length > 0) add(runScanner([...rest, ...named]));
  // The walk, for the kinds of file not in LOCKFILES. It may find nothing: the named run answered.
  const walk = [...rest, '--allow-no-lockfiles', ...(scan.recursive ? ['--recursive'] : [])];
  for (const dir of [...scan.excludes, '.claude/worktrees']) walk.push('--experimental-exclude', dir);
  add(runScanner([...walk, ...scan.folders]));

  const note =
    files.length > 0
      ? `Scanned ${files.length} lockfile${files.length === 1 ? '' : 's'}: ${files.join(', ')}`
      : named.length > 0
        ? 'Scanned the lockfiles named in the arguments.'
        : 'This checkout has no lockfile, so there was nothing to scan.';
  return { results: [...byFile.values()], note };
}

/** Exits 2 when a pnpm lockfile lists registry packages the scanner did not report reading. */
function requireWholePnpmLocks(results, args) {
  const read = new Map();
  for (const result of results) {
    const file = result.source?.path;
    if (!file || path.basename(file) !== 'pnpm-lock.yaml') continue;
    const packages = read.get(path.resolve(file)) || new Set();
    for (const { package: found } of result.packages || []) packages.add(`${found?.name}@${found?.version}`);
    read.set(path.resolve(file), packages);
  }
  // A named lockfile missing from the results was not read at all.
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i] === '--lockfile' || args[i] === '-L' ? args[i + 1] : /^(?:--lockfile|-L)=(.*)$/u.exec(args[i])?.[1];
    const file = value && path.resolve(value.replace(/^[^/\\]*:(?![\\/])/u, ''));
    if (file && path.basename(file) === 'pnpm-lock.yaml' && !read.has(file)) read.set(file, new Set());
  }
  let partial = false;
  for (const [file, packages] of read) {
    const locked = pnpmLockedPackages(fs.readFileSync(file, 'utf8'));
    const missing = [...locked].filter((id) => !packages.has(id));
    if (missing.length === 0) continue;
    partial = true;
    process.stderr.write(
      `osv-scanner read ${locked.size - missing.length} of the ${locked.size} packages in ${path.relative(process.cwd(), file)}, so this scan proves nothing.\n` +
        `  Not read: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}\n` +
        '  An osv-scanner too old to read a two-part pnpm lockfile does this; use 2.7.1 or newer.\n'
    );
  }
  if (partial) process.exit(2);
}

/** One osv-scanner run's results. Exits 2 when the run proves nothing. */
function runScanner(args) {
  const run = spawnSync('osv-scanner', [...args, '--all-packages', '--format', 'json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  if (run.error) {
    process.stderr.write(`osv-scanner could not be run: ${run.error.message}\n`);
    process.exit(2);
  }

  // 0 clean, 1 findings. Anything else is the scanner reporting its own failure, and
  // its empty result set means nothing.
  if (run.status !== 0 && run.status !== 1) {
    process.stderr.write(`osv-scanner exited ${run.status}, so this scan proves nothing:\n`);
    process.stderr.write(`${(run.stderr || run.stdout || '').slice(0, 2000)}\n`);
    process.exit(2);
  }

  let results;
  try {
    // Even a scan of nothing answers with a list, and exit 1 always comes with a finding.
    results = JSON.parse(run.stdout).results;
    if (!results.every((result) => Array.isArray(result.packages))) throw new Error('incomplete');
    const found = results.some((result) => result.packages.some((entry) => entry.groups?.length || entry.vulnerabilities?.length));
    if (run.status === 1 && !found) throw new Error('no finding');
  } catch {
    // A scanner that produced something unreadable is not a scanner that found nothing.
    process.stderr.write('osv-scanner produced no usable results, so this scan proves nothing:\n');
    process.stderr.write(`${run.stdout.slice(0, 2000)}\n${run.stderr.slice(0, 2000)}\n`);
    process.exit(2);
  }
  requireWholePnpmLocks(results, args);
  return results;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--self-test')) {
    npmSelfTest();
    return selfTest();
  }
  const strict = argv.includes('--strict');
  const supplied = argv.includes('--') ? argv.slice(argv.indexOf('--') + 1) : [];

  /** What a repository with no gate shape of its own gets. */
  const DEFAULT_SCAN = [
    'scan',
    'source',
    '--recursive',
    '--allow-no-lockfiles',
    '--experimental-exclude',
    'node_modules',
    '--experimental-exclude',
    '.next',
    '--experimental-exclude',
    'dist',
    '--experimental-exclude',
    'build',
    '--experimental-exclude',
    'target',
    '--experimental-exclude',
    'archive',
    '.',
  ];

  const { results, note } = scanAll(supplied.length > 0 ? supplied : DEFAULT_SCAN);

  const blocking = [];
  const informational = [];

  for (const result of results) {
    const lockPath = result.source?.path || '';
    for (const entry of result.packages || []) {
      // `--all-packages` lists the clean ones too.
      if (!entry.groups?.length && !entry.vulnerabilities?.length) continue;
      const { name, version, ecosystem } = entry.package || {};
      const ids = (entry.groups || []).flatMap((group) => group.ids || []);
      const severity = (entry.groups || [])
        .map((group) => Number(group.max_severity))
        .filter((value) => Number.isFinite(value))
        .reduce((highest, value) => Math.max(highest, value), 0);

      const line = {
        text: `${name}@${version} (${ecosystem}) — ${ids.length} advisor${ids.length === 1 ? 'y' : 'ies'}${severity ? `, max severity ${severity}` : ''}`,
        ids,
        where: path.relative(process.cwd(), lockPath) || lockPath,
      };

      if (!strict && devOnly(lockPath, name, version)) informational.push(line);
      else blocking.push(line);
    }
  }

  if (informational.length > 0) {
    process.stdout.write(`\nDev-only, reported and not blocking (${informational.length}):\n`);
    for (const line of informational) {
      process.stdout.write(`  ${line.text}\n    ${line.where} — ${line.ids.join(', ')}\n`);
    }
    process.stdout.write(
      '\n  These reach no deployed surface: they run on our own machines, on our own\n' +
        '  source. Worth fixing on the next pass, not worth stopping a deploy for.\n' +
        '  `node scripts/osv-gate.mjs --strict` blocks on them too.\n'
    );
  }

  if (blocking.length > 0) {
    process.stderr.write(`\nBlocking (${blocking.length}):\n`);
    for (const line of blocking) {
      process.stderr.write(`  ${line.text}\n    ${line.where} — ${line.ids.join(', ')}\n`);
    }
    process.stderr.write('\nThese ship. Fix them before merging.\n');
    process.exit(1);
  }

  process.stdout.write(
    informational.length > 0
      ? '\nNothing blocking.\n'
      : 'No issues found.\n'
  );
  process.stdout.write(`${note}\n`);
}

// Node runs the real path of a symlinked script (macOS's temp folders are
// symlinks), so compare real paths: with path.resolve the gate ran nothing and
// passed when called through a symlink.
function isMain() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMain()) main();
