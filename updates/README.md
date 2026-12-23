# The private update feed

A signed manifest per app and platform, and the files it names, served from a
private bucket. [`FORMAT.md`](FORMAT.md) is the format and the addresses.

The bucket, the Worker and its address have existed since 2026-12-22, and the
bucket is empty: no key exists, so everything but `/version` answers 404, and no
app reads it. Installed apps still use the public feed described in the
[root README](../README.md), which this does not change.

| Folder       | What it is                                                  |
| ------------ | ----------------------------------------------------------- |
| `worker/`    | The Cloudflare Worker that serves the feed                  |
| `publish/`   | The publish and withdraw command                            |
| `signer/`    | The helper that holds the signing key on the publishing Mac |
| `vectors/`   | Test files the apps' update module checks too               |
| `format.mjs` | The format, for the command and the tests                   |

## Publishing

```bash
node updates/publish/cli.mjs publish --app <app> --platform <platform> --version <x.y.z> --file <file> --notes-file <notes> --store <store>
```

`<platform>` is `macos-aarch64` or `windows-x86_64`. Nothing changes without
`--apply`. `<store>` is `dir:<folder>` for a trial on this computer, signed with
a key made for that run (`--trial-key <file>` keeps one for the next run; keep
the file out of any repository), or `r2` for the real bucket. A publish to
`r2` also needs `--signer-helper <path>`, the helper below.

- A Mac file is a zip of the one app: `ditto -c -k --keepParent <App>.app <file>`.
  The app inside must carry the published version.
- A Windows file is the installer.

A publish uploads the file, reads it back and checks its hash, signs the
manifest, and replaces `latest` last. It keeps the newest five versions. If it
stops part way, run it again with the same file.

## Withdrawing

```bash
node updates/publish/cli.mjs withdraw --app <app> --platform <platform> --store <store> --apply
```

The previous version's manifest is put back and the withdrawn file is removed,
so nobody else is offered it. Copies already on it stay until a higher version
is published; its number is not used again.

## The signing key

`signer/` is a small Swift program. It keeps the Ed25519 key encrypted on disk
to a key in the Mac's Secure Enclave that needs a current fingerprint for every
use. Build and sign it on the publishing Mac:

```bash
JAMARQ_SIGNING_IDENTITY="<certificate name>" updates/signer/build.sh
```

It and its key file go in `~/Library/Application Support/JAMARQ Updates/`.

| Command                            | What it does                                                                         | Touch ID |
| ---------------------------------- | ------------------------------------------------------------------------------------ | -------- |
| `make --offline-copy <file>`       | Makes the main key, writes the offline copy, stores the key and checks it comes back | once     |
| `make-spare --offline-copy <file>` | Makes the spare key, which exists only in its offline copy                           | no       |
| `restore --offline-copy <file>`    | Stores the key again from the offline copy                                           | once     |
| `public`                           | Prints the public key                                                                | no       |
| `sign`                             | Signs the manifest payload on standard input                                         | once     |

- **The offline copy is the key itself.** It is written only when a key is made,
  never over a file and never inside a repository. Keep it off this Mac and out
  of any synced folder. There is no command that writes it again.
- **If fingerprints are added or removed,** the stored guard key stops working
  for good. Run `restore` with the offline copy. Apps notice nothing: the signing
  key is the same. A new Mac is the same: build the helper, then `restore`.
- **Approve only a prompt you started.** The prompt names the app, version and
  platform being signed. But any program running as you can ask the Enclave to
  use the stored guard key and word its own prompt.
- A publish asks once for each platform.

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
