# Update feed format, version 1

What the publish command writes and every app reads. The files in `vectors/`
are the test of this page: both sides check them.

## Manifest

A manifest is two parts:

1. The first line: 128 lowercase hex digits and a line feed. This is the
   Ed25519 signature.
2. Everything after that line feed: the payload, a UTF-8 JSON object.

The signature covers the payload's exact bytes. A reader checks it before it
parses anything, and never re-serialises the JSON first. A manifest is at most
65536 bytes.

| Field       | Value                                                                        |
| ----------- | ---------------------------------------------------------------------------- |
| `format`    | `1`                                                                          |
| `app`       | `a-z`, `0-9` and `-`, starting with a letter or digit, at most 40 characters |
| `platform`  | `macos-aarch64` or `windows-x86_64`                                          |
| `version`   | `MAJOR.MINOR.PATCH`, each part 1 to 9 digits with no leading zero            |
| `size`      | the file's length in bytes, 1 to 2147483648                                  |
| `sha256`    | the file's SHA-256, 64 lowercase hex digits                                  |
| `notes`     | what changed, as plain text; may be empty                                    |
| `published` | when it was published, ISO 8601 UTC                                          |

A reader ignores a field it does not know.

## Files

The manifest does not name its file. The name follows from the signed fields:

- `macos-aarch64`: `<app>-<version>-macos-aarch64.app.zip`, a zip holding the
  one `.app` folder.
- `windows-x86_64`: `<app>-<version>-windows-x86_64-setup.exe`, the installer.

A version's file never changes once published.

## Addresses

- `/v1/<app>/<platform>/latest`: the current manifest.
- `/v1/<app>/<platform>/<file>`: a file, with `HEAD` and single byte ranges.

Every request carries `Authorization: Bearer <app key>`. A request without that
app's key, and a request for something that is not there, get the same `404`.
The key only keeps the files out of casual reach: the signature is what makes
an update safe to install.

## Versions

A reader offers a release only when its version is higher than its own. A build
from main, such as `0.92.0+main.abc1234`, compares as `0.92.0`, so it is offered
only a higher published version.
