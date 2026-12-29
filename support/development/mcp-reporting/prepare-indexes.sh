#!/usr/bin/env bash
# Mongo's entrypoint runs this once on an empty demo volume. Keep the shared
# index definitions outside initdb.d so the default databases are never created.
(
  set -euo pipefail
  sed -e "s/'redbox-portal'/'reporting-demo-portal'/g" \
      -e "s/'redbox-storage'/'reporting-demo-storage'/g" \
      /opt/mongodb-persistence-indexes.js | mongosh --quiet --file /dev/stdin
)
