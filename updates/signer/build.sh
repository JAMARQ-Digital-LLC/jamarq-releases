#!/usr/bin/env bash
# Builds the signing helper and signs it. Run it yourself on the Mac that
# publishes; nothing else does.
#
#   JAMARQ_SIGNING_IDENTITY="<name of your code signing certificate>" updates/signer/build.sh
set -euo pipefail
: "${JAMARQ_SIGNING_IDENTITY:?set it to the name of your code signing certificate}"
source_dir="$(cd "$(dirname "$0")" && pwd)"
# Outside the checkout, so that changing branches does not change the helper.
target_dir="${HOME}/Library/Application Support/JAMARQ Updates"
mkdir -p "${target_dir}"
swiftc -O -parse-as-library "${source_dir}/core.swift" "${source_dir}/secure-enclave.swift" \
  -o "${target_dir}/update-key"
codesign --force --options runtime --identifier digital.jamarq.update-key \
  --sign "${JAMARQ_SIGNING_IDENTITY}" "${target_dir}/update-key"
echo "Built ${target_dir}/update-key"
