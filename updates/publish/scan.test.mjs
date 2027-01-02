// The look for secrets inside an app's files, with the real Gitleaks and 7-Zip.
// Every "secret" is put together here, so none is written in this file.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { run } from "./cli.mjs";
import { scanForSecrets } from "./scan.mjs";

const temps = [];
const temp = () => {
  temps.push(mkdtempSync(join(tmpdir(), "jamarq-scan-test-")));
  return temps.at(-1);
};
after(() => temps.forEach((path) => rmSync(path, { recursive: true, force: true })));

const MAC = "macos-aarch64";
const WINDOWS = "windows-x86_64";
const letters = "q7Zk2Vx9Rb4Lm1Tn8Wc5Yd3Hf6Jg0Ps";
const random = (length) => letters.repeat(5).slice(0, length);
const SECRETS = {
  "jamarq-github-token": ["gh", "p_", random(36)].join(""),
  "jamarq-ai-key": ["sk-", "ant-api03-", random(93), "AA"].join(""),
  "jamarq-stripe-key": ["sk_", "live_", random(24)].join(""),
  "jamarq-square-secret": ["sq0", "csp-", random(43)].join(""),
  "jamarq-signed-token": ["ey", "Jhb", random(20), ".ey", "Jpc", random(30), ".", random(60)].join(
    "",
  ),
};

/** A program: text with nothing around it but machine code, as a compiler leaves it. */
const program = (text, wide = false) =>
  Buffer.concat([
    Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 1, 2, 3]),
    Buffer.from(`could not open the file${text}the next message`, wide ? "utf16le" : "latin1"),
    Buffer.from([0, 0xff, 0x90, 0]),
  ]);

function folderOf(files) {
  const folder = temp();
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), bytes);
  }
  return folder;
}

const BINARY = "Scratch.app/Contents/MacOS/Scratch";
const mac = (text, more = {}) => folderOf({ [BINARY]: program(text), ...more });

function zipped(folder) {
  const path = join(temp(), "app.zip");
  const names = ["7zz", "7z"];
  const done = names.some(
    (name) => spawnSync(name, ["a", "-tzip", path, "."], { cwd: folder }).status === 0,
  );
  assert.ok(done, "these tests need 7-Zip");
  return path;
}

test("a clean app passes, from its zip and from its folder", async () => {
  const lines = [];
  const log = (line) => lines.push(line);
  await scanForSecrets({ platform: MAC, path: zipped(mac("")) }, { log });
  await scanForSecrets({ platform: MAC, path: "unused", contents: mac("") }, { log });
  assert.deepEqual(lines, Array(2).fill(`No secrets found in the 1 files for ${MAC}.`));
});

for (const [rule, secret] of Object.entries(SECRETS)) {
  test(`${rule}: found inside a program, named and never shown`, async () => {
    const files = { "Scratch.app/Contents/Info.plist": "a line\nanother line of the app\n" };
    await assert.rejects(
      scanForSecrets({ platform: MAC, path: zipped(mac(secret, files)) }),
      (error) => {
        assert.ok(error.message.includes(`${BINARY} (${rule})`), error.message);
        assert.ok(!error.message.includes(secret.slice(8)));
        return true;
      },
    );
  });
}

test("text kept two bytes to a letter is read", async () => {
  const folder = folderOf({ "app.exe": program(SECRETS["jamarq-github-token"], true) });
  await assert.rejects(
    scanForSecrets({ platform: WINDOWS, contents: folder }),
    /app\.exe \(jamarq-github-token\)/,
  );
});

test("the file named is the one that holds it, across many pieces", async () => {
  // One run of six million characters, which a pattern can't take in.
  const filler = Buffer.from("an ordinary line of text\n".repeat(250_000));
  const folder = mac("", {
    "Scratch.app/a.txt": filler,
    "Scratch.app/b.txt": `one line\nsecond ordinary line ${SECRETS["jamarq-stripe-key"]}\n`,
    "Scratch.app/c.txt": filler,
  });
  await assert.rejects(scanForSecrets({ platform: MAC, contents: folder }), (error) => {
    assert.match(error.message, /b\.txt \(/);
    assert.doesNotMatch(error.message, /[ac]\.txt/);
    return true;
  });
});

test("a list of key prefixes is not a key", async () => {
  const prefixes = [
    "sk-",
    "proj-",
    "cf",
    "k_",
    "sq0",
    "csp-",
    "sandbox-",
    "sq0",
    "idb-",
    "github",
    "_pat_",
  ].join("");
  await scanForSecrets({ platform: MAC, contents: mac(prefixes) });
});

test("a list of key prefixes run into ordinary words is not a key", async () => {
  const words = "blockersfullTextcalendarintervalpassedreason";
  const found = ["AK", "IA", "AI", "za", words].join("");
  const github = ["o_", "p_", "r_", "u_"].map((kind) => ["gh", kind, words]);
  for (const text of [["gh", "s_", found], ["AI", "za", words], ...github]) {
    await scanForSecrets({ platform: MAC, contents: mac(text.join("")) });
  }
});

test("a key with words beside it, or with no digit, is still found", async () => {
  const noDigit = "qZkVxRbLmTnWcYdHfJgPsqZkVxRbLmTnWcYdHfJg";
  for (const text of [
    ["gh", "s_", random(36), "blockersfullText"],
    ["gh", "s_", noDigit.slice(0, 36)],
    ["gh", "p_", noDigit.slice(0, 36)],
    ["AI", "za", noDigit.slice(0, 35)],
    ["AI", "za", random(35), "calendarinterval"],
  ]) {
    await assert.rejects(
      scanForSecrets({ platform: MAC, contents: mac(text.join("")) }),
      /looks like a secret/,
    );
  }
});

test("a file that can't be opened, or holds no program, stops the publish", async () => {
  const folder = temp();
  const setup = join(folder, "setup.exe");
  writeFileSync(setup, "MZ not something 7-Zip can open");
  await assert.rejects(
    scanForSecrets({ platform: WINDOWS, path: setup }),
    /could not be opened.*--contents/,
  );
  const empty = folderOf({ "readme.txt": "only a note" });
  await assert.rejects(
    scanForSecrets({ platform: MAC, path: zipped(empty) }),
    /could not be opened/,
  );
  await assert.rejects(scanForSecrets({ platform: MAC, contents: empty }), /does not hold/);
});

test("a link is not followed out of the app", async () => {
  const outside = folderOf({ "key.txt": SECRETS["jamarq-stripe-key"] });
  const folder = mac("");
  symlinkSync(outside, join(folder, "link"));
  await scanForSecrets({ platform: MAC, contents: folder });
});

test("the publish command scans before it signs or writes, in a dry run too", async () => {
  const folder = temp();
  const store = `dir:${join(folder, "feed")}`;
  const args = (file, more = []) => [
    "publish",
    "--app",
    "scratch-app",
    "--version",
    "1.0.0",
    "--file",
    `${MAC}=${file}`,
    "--store",
    store,
    ...more,
  ];
  const lines = [];
  const log = (line) => lines.push(line);
  const bad = zipped(mac(SECRETS["jamarq-ai-key"]));
  for (const more of [[], ["--apply"]]) {
    await assert.rejects(run(args(bad, more), { log }), /looks like a secret/);
  }
  assert.ok(!lines.some((line) => line.startsWith("Publish")));
  await assert.rejects(
    run(args(bad, ["--contents", `${WINDOWS}=${folder}`]), { log }),
    /which has no --file/,
  );
  assert.equal((await run(args(zipped(mac("")), ["--apply"]), { log })).published, true);
});
