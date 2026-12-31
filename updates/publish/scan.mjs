// Looks for secrets inside the files about to be published. An installer goes
// to other people's computers, and a key inside one has to be replaced.
//
// Each file is unpacked into a temporary folder and the readable text in every
// file it holds goes to Gitleaks, with scan.toml. Gitleaks skips programs by
// itself, so the text is taken out of them here. A file that can't be unpacked,
// or a missing tool, stops the publish: a scan that did not happen is not a
// clean one.
//
// It cannot see into text a program keeps compressed, such as the page files
// Tauri packs into its executable.

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  accessSync,
  constants,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PIECE = 4_000_000;
const AT_ONCE = 4;
const RULES = fileURLToPath(new URL("./scan.toml", import.meta.url));
// Shorter runs are mostly machine code, and no key is that short.
const SHORTEST = 16;

/** The first of these programs on the path, or where Homebrew puts them: an app opened from the Dock has a short path. */
function tool(names, env) {
  const folders = [...(env.PATH ?? "").split(delimiter), "/opt/homebrew/bin", "/usr/local/bin"];
  for (const name of names) {
    for (const folder of folders.filter(Boolean)) {
      const at = join(folder, name);
      try {
        accessSync(at, constants.X_OK);
        return at;
      } catch {
        // Not in this folder.
      }
    }
  }
  throw new Error(`the scan for secrets needs ${names[0]}: install it and run this again`);
}

/** Every ordinary file under `folder`. Links are not followed out of it. */
function filesIn(folder) {
  return readdirSync(folder).flatMap((name) => {
    const at = join(folder, name);
    const kind = lstatSync(at);
    if (kind.isDirectory()) return filesIn(at);
    return kind.isFile() ? [at] : [];
  });
}

const readable = (byte) =>
  (byte >= 0x20 && byte <= 0x7e) || byte === 0x09 || byte === 0x0a || byte === 0x0d;

/**
 * The runs of readable text in a file, program or not. Read byte by byte: a
 * pattern over one long run overflows the stack.
 */
export function readableText(bytes) {
  const runs = [];
  // `step` 2 is the text Windows programs keep two bytes to a letter.
  const collect = (step, isLetter) => {
    for (let at = 0; at < bytes.length; at += 1) {
      if (!isLetter(at)) continue;
      const start = at;
      while (at < bytes.length && isLetter(at)) at += step;
      if ((at - start) / step >= SHORTEST) {
        const run = bytes.toString("latin1", start, at);
        runs.push(step === 1 ? run : run.replaceAll("\0", ""));
      }
      at -= 1;
    }
  };
  collect(1, (at) => readable(bytes[at]));
  collect(2, (at) => readable(bytes[at]) && bytes[at + 1] === 0);
  return runs;
}

/**
 * The files' text in pieces of about PIECE characters, each with the line its
 * parts of each file start on. A run of text is never cut in two.
 */
function piecesOf(folder, files) {
  const pieces = [];
  let piece = null;
  for (const file of files) {
    const name = relative(folder, file);
    let named = null;
    for (const run of readableText(readFileSync(file))) {
      if (!piece || piece.size > PIECE) {
        piece = { text: [], size: 0, line: 1, starts: [] };
        pieces.push(piece);
      }
      if (named !== piece) piece.starts.push({ line: piece.line, file: name });
      named = piece;
      piece.text.push(run);
      piece.size += run.length;
      piece.line += run.split("\n").length;
    }
  }
  return pieces;
}

/** What Gitleaks finds in one piece, as `file (rule)`. */
async function findIn({ text, starts }, { gitleaks, temp, report }) {
  const child = spawn(
    gitleaks,
    [
      "stdin",
      "--config",
      RULES,
      "--redact=100",
      "--no-banner",
      "--no-color",
      "--ignore-gitleaks-allow",
      "--exit-code",
      "7",
      "--report-format",
      "json",
      "--report-path",
      report,
    ],
    // Its own ignore file is looked for in the working folder: there is none.
    { cwd: temp, stdio: ["pipe", "ignore", "ignore"] },
  );
  // Gitleaks stopping early shows in its exit code, not here.
  child.stdin.on("error", () => {});
  child.stdin.end(text.join("\n"));
  const [code] = await once(child, "close");
  if (code !== 0 && code !== 7) throw new Error("the scan for secrets did not finish");
  const found = JSON.parse(readFileSync(report, "utf8")) ?? [];
  if (code === 7 && !found.length) throw new Error("the scan for secrets did not finish");
  return found.map(({ RuleID, StartLine }) => {
    const { file } = starts.findLast((start) => start.line <= StartLine) ?? starts[0];
    return `${file} (${RuleID})`;
  });
}

function unpack(path, into, { env }) {
  const done = spawnSync(tool(["7zz", "7z"], env), ["x", "-y", "-bd", `-o${into}`, "--", path], {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });
  return done.status === 0;
}

/** Whether a folder holds the program itself, and not only an installer's wrapping. */
const holdsProgram = (platform, files) =>
  platform.startsWith("windows")
    ? files.some((file) => /\.(exe|dll)$/i.test(file))
    : files.some((file) => /\.app\/Contents\/MacOS\/[^/]+$/.test(file));

/**
 * Stops unless Gitleaks finds nothing in `path`. With `contents`, the folder
 * the installer was made from is read instead of the installer. The error says
 * which file and which rule, never the secret.
 */
export async function scanForSecrets(
  { platform, path, contents },
  { env = process.env, log = () => {} } = {},
) {
  const gitleaks = tool(["gitleaks"], env);
  const temp = mkdtempSync(join(tmpdir(), "jamarq-scan-"));
  try {
    const folder = contents ?? join(temp, "files");
    const opened = contents !== undefined || unpack(path, folder, { env });
    const files = opened ? filesIn(folder) : [];
    if (!holdsProgram(platform, files)) {
      throw new Error(
        contents === undefined
          ? `${platform}: the file could not be opened to look for secrets. Give the folder it was made from: --contents ${platform}=<folder>`
          : `${platform}: ${contents} does not hold the app's program`,
      );
    }
    const pieces = piecesOf(folder, files);
    const said = new Set();
    const next = async () => {
      for (let piece = pieces.pop(); piece; piece = pieces.pop()) {
        const report = join(temp, `${pieces.length}.json`);
        for (const one of await findIn(piece, { gitleaks, temp, report })) said.add(one);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    if (said.size) {
      throw new Error(
        `${platform}: this looks like a secret inside the app: ${[...said].join(", ")}. Take it out, replace the key and build again`,
      );
    }
    log(`No secrets found in the ${files.length} files for ${platform}.`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
