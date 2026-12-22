# The private update feed

A signed manifest per app and platform, and the files it names, served from a
private bucket. [`FORMAT.md`](FORMAT.md) is the format and the addresses.

It is being built and is not live: no bucket, Worker, key or address exists yet,
and no app reads it. Installed apps still use the public feed described in the
[root README](../README.md), which this does not change.

| Folder       | What it is                                    |
| ------------ | --------------------------------------------- |
| `worker/`    | The Cloudflare Worker that serves the feed    |
| `publish/`   | The publish and withdraw command              |
| `vectors/`   | Test files the apps' update module checks too |
| `format.mjs` | The format, for the command and the tests     |

## Publishing

```bash
node updates/publish/cli.mjs publish --app <app> --platform <platform> --version <x.y.z> --file <file> --notes-file <notes> --store <store>
```

`<platform>` is `macos-aarch64` or `windows-x86_64`. Nothing changes without
`--apply`. `<store>` is `dir:<folder>` for a trial on this computer, signed with
a key made for that run (`--trial-key <file>` keeps one for the next run; keep
the file out of any repository), or `r2` for the real bucket. Publishing to `r2` is
refused until the signing key exists.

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

## The real bucket

The command reads `JAMARQ_UPDATES_R2_ACCOUNT_ID`,
`JAMARQ_UPDATES_R2_ACCESS_KEY_ID` and `JAMARQ_UPDATES_R2_SECRET_ACCESS_KEY`,
for a key that can read and write the `jamarq-updates` bucket only.

## The Worker

Each app has its own key. The Worker holds only its SHA-256, in a secret named
`APP_KEY_SHA256_<APP>` (dashes as underscores); two hashes, comma-separated,
while a key is replaced. It logs no requests. `GET /version` answers without a
key with the build stamp, from the `BUILD_VERSION` and `BUILD_COMMIT` variables
a deploy sets. There is no deploy workflow yet.

```bash
cd updates/worker && pnpm install --frozen-lockfile && pnpm run verify
```
