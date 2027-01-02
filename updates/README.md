# The private update feed

A signed manifest per app and platform, and the files it names, served from a
private bucket. [`FORMAT.md`](FORMAT.md) is the format and the addresses.

The bucket, the Worker and its address have existed since 2026-12-22, and Atlas
0.94.0 and 0.94.1 were published to it on 2026-12-23. Apps not yet moved to it
still use the public feed described in the [root README](../README.md), which
this does not change.

| Folder       | What it is                                                  |
| ------------ | ----------------------------------------------------------- |
| `worker/`    | The Cloudflare Worker that serves the feed                  |
| `publish/`   | The publish and withdraw command, and its scan for secrets  |
| `signer/`    | The helper that holds the signing key on the publishing Mac |
| `vectors/`   | Test files the apps' update module checks too               |
| `format.mjs` | The format, for the command and the tests                   |

## Publishing

A release is one version for the Mac, Windows or both, signed with one Touch ID:

```bash
node updates/publish/cli.mjs publish --app <app> --version <x.y.z> --file macos-aarch64=<file> --file windows-x86_64=<file> --notes-file <notes> --store <store>
```

Give one `--file` to publish for one computer. Nothing changes without
`--apply`. `<store>` is `dir:<folder>` for a trial on this computer, signed with
a key made for that run (`--trial-key <file>` keeps one for the next run; keep
the file out of any repository), or `r2` for the real bucket. A publish to
`r2` also needs `--signer-helper <path>`, the helper below.

- A Mac file is a zip of the one app: `ditto -c -k --keepParent <App>.app <file>`.
  The app inside must carry the published version.
- A Windows file is the installer.

A release is checked for every platform first, and nothing changes if any of
them would refuse. A platform that already has this version with the same file
is said and left out. With `--apply` the helper is asked whether it can sign a
release before anything is uploaded. Then every file is uploaded, read back and
checked, the helper signs all the manifests at one prompt, every version's
manifest is saved, and each `latest` is replaced, last. Only then are old
versions cleared; the newest five are kept. If it stops part way, it says what
is published and what is not: run the same command again to finish.

Before any of that, and in a dry run too, each file is unpacked and searched for
secrets (`publish/scan.mjs`, `publish/scan.toml`). One found, a file that can't
be opened or a missing tool stops the publish. It needs `gitleaks` and `7zz`
(`brew install gitleaks sevenzip`), and names the file and the rule, never the
secret. Three limits:

- An installer 7-Zip can't open, which today means one made with Inno Setup,
  needs the folder it was made from: `--contents windows-x86_64=<folder>`.
- A program that hides keys holds a list of their prefixes, which can run into
  ordinary words. Such a GitHub or Google match, with no digit and ten small
  letters in a row, is not taken for a key; about one real key in 40,000 looks
  like that.
- Text a program keeps compressed is not read, such as the page files Tauri packs
  into its executable.

The one-platform form, `--platform <platform> --file <file>`, still works. It
signs with the helper's `sign`, so an older helper can run it.

## Withdrawing

```bash
node updates/publish/cli.mjs withdraw --app <app> --platform <platform> --store <store> --apply
```

The previous version's manifest is put back and the withdrawn file is removed,
so nobody else is offered it. Copies already on it stay until a higher version
is published; its number is not used again.

Give `--platform` twice to withdraw both computers' current versions, which need
not be the same number. Both are checked before either changes, and the command
says what each goes back to (try it without `--apply` first). If it stops part
way, name only the platform it says is still offered: the same command again
would take a second version off the one already done. Withdrawing signs
nothing, so it asks for no Touch ID.

## Status

```bash
node updates/publish/cli.mjs status --app <app> --platform <platform> --platform <platform> --store <store> --json
```

It only reads. For each platform it gives the live `version` and when it was
`published` (both null when nothing is), the versions `kept`, and `withdrawTo`,
what a withdraw would go back to (null for nothing). `--json` prints one object,
`{"app": ..., "platforms": {"<platform>": {...}}}`; without it, one line each.
Against `r2` it needs the storage key below.

## The signing key

`signer/` is a small Swift program. It keeps the Ed25519 key encrypted on disk
to a key in the Mac's Secure Enclave that needs a current fingerprint for every
use. Build and sign it on the publishing Mac:

```bash
JAMARQ_SIGNING_IDENTITY="<certificate name>" updates/signer/build.sh
```

It and its key file go in `~/Library/Application Support/JAMARQ Updates/`.

A change to `signer/core.swift` takes effect only when the helper is built
again, by the command above from an up-to-date checkout of `main`. Building
again leaves the key file alone and needs no `restore`. A helper built before
`sign-release` can't publish a release, and the command says to rebuild it.

| Command                            | What it does                                                                         | Touch ID |
| ---------------------------------- | ------------------------------------------------------------------------------------ | -------- |
| `make --offline-copy <file>`       | Makes the main key, writes the offline copy, stores the key and checks it comes back | once     |
| `make-spare --offline-copy <file>` | Makes the spare key, which exists only in its offline copy                           | no       |
| `restore --offline-copy <file>`    | Stores the key again from the offline copy                                           | once     |
| `public`                           | Prints the public key                                                                | no       |
| `sign`                             | Signs the manifest payload on standard input                                         | once     |
| `sign-release`                     | Signs one app version's payloads, a JSON array of one or two in base64               | once     |
| `can <command>`                    | Exits 0 when this build knows the command                                            | no       |

- **The offline copy is the key itself.** It is written only when a key is made,
  never over a file and never inside a repository. Keep it off this Mac and out
  of any synced folder. There is no command that writes it again.
- **If fingerprints are added or removed,** the stored guard key stops working
  for good. Run `restore` with the offline copy. Apps notice nothing: the signing
  key is the same. A new Mac is the same: build the helper, then `restore`.
- **Approve only a prompt you started.** The prompt names the app, version and
  computers being signed: `sign atlas 0.95.0 for Mac and Windows`. From the
  one-platform form it names the platform, `for macos-aarch64`. But any program
  running as you can ask the Enclave to use the stored guard key and word its
  own prompt.
- A release asks once; the one-platform form asks once for its platform.
- `sign-release` signs nothing unless every payload is a manifest's and, with
  two, they are one app and version for two platforms.

The tests build the helper with a guard key in software (`signer/test/`), on
macOS only. They never touch the Secure Enclave or bring up Touch ID.

## The real bucket

The command reads `JAMARQ_UPDATES_R2_ACCOUNT_ID`,
`JAMARQ_UPDATES_R2_ACCESS_KEY_ID` and `JAMARQ_UPDATES_R2_SECRET_ACCESS_KEY`,
for a key that can read and write the `jamarq-updates` bucket only.

## The Worker

Each app has its own key. The Worker holds only its SHA-256, in a secret named
`APP_KEY_SHA256_<APP>` (dashes as underscores); two hashes, comma-separated,
while a key is replaced. It logs no requests. `GET /version` answers without a
key with the build stamp, from the `BUILD_VERSION` and `BUILD_COMMIT` variables
a deploy sets. There is no deploy workflow yet: a deploy is run by hand, on the
owner's yes, from a clean checkout of `main`.

```bash
cd updates/worker && pnpm install --frozen-lockfile && pnpm run verify
```
