#!/usr/bin/env bash
set -euo pipefail

action="${1:?expected publish or receive}"
image="${2:?expected image tag}"
case "$image" in
  test|runtime|runtime-pdfgen-test) ;;
  *) echo 'Unknown ReDBox workspace image' >&2; exit 1 ;;
esac
directory="${3:-/tmp/docker-images}"
archive="$directory/redbox-portal-$image.tar"
metadata="$archive.sha256"
valid_checksum() { [[ "$1" =~ ^sha256:[a-f0-9]{64}$ ]]; }
# Hash the saved artifact: Docker's .Id changes meaning across storage backends,
# and imported classic archives do not carry a config.digest annotation.
archive_checksum() {
  local checksum
  checksum="$(sha256sum "$archive")"
  printf 'sha256:%s\n' "${checksum%% *}"
}

case "$action" in
  publish)
    mkdir -p "$directory"
    # A failed retry must not leave stale metadata identifying an earlier archive.
    rm -f "$metadata" "$archive"
    start=$SECONDS
    docker save -o "$archive" "redbox-portal:$image"
    echo "Workspace image save seconds: $((SECONDS - start))"
    archive_checksum >"$metadata"
    echo "Saved $image archive checksum: $(cat "$metadata")"
    ;;
  receive)
    # Read data, never source workspace metadata as executable shell code.
    mapfile -t fields <"$metadata"
    [[ "${#fields[@]}" == 1 ]] && valid_checksum "${fields[0]}" || { echo 'Invalid expected archive checksum' >&2; exit 1; }
    expected_checksum="${fields[0]}"
    actual="$(archive_checksum)"
    [[ "$actual" == "$expected_checksum" ]] || { echo "$image archive checksum mismatch: expected $expected_checksum, received $actual" >&2; exit 1; }
    echo "Verified $image archive checksum: $actual"
    start=$SECONDS
    docker load -i "$archive"
    echo "$image image load seconds: $((SECONDS - start))"
    ;;
  *) echo 'Expected publish or receive' >&2; exit 1 ;;
esac
