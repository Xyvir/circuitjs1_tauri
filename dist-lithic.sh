#!/usr/bin/env bash
set -euo pipefail

# A third deployment shape beside dist.sh (versioned) and dist-offline.sh
# (unversioned): ONE JavaScript file, so the whole app can live inside a single
# HTML document. The Lithic plugin mounts it that way, and a frame fed by
# srcdoc has no server to fetch a second file from.
#
# Output: circuitjs-site.zip, holding the CONTENTS of site/, so the entry point
# is circuitjs.html at the archive root.

DIR="$(pwd)"

echo "=== Building single-file TypeScript app ==="
( cd "$DIR/ts" && LITHIC_SINGLE_FILE=1 npm run build )

rm -rf site circuitjs-site.zip
mkdir site
cp -r "$DIR/ts/dist/." site

# The entry page carries two things a single-document build cannot keep: a
# Dropbox script tag that loads from dropbox.com (optional; the app guards for
# its absence), and a manifest link with an absolute path that no bundled copy
# can resolve. Both are dropped here, before the gates below.
sed '/dropbox\.com/d; /rel="manifest"/d' site/circuitjs.html > site/circuitjs.html.tmp
mv site/circuitjs.html.tmp site/circuitjs.html

echo "=== Checking the result is one script with no run-time imports ==="
SCRIPTS=$(find site/circuitjs -maxdepth 1 -name '*.js' | wc -l | tr -d ' ')
if [ "$SCRIPTS" -ne 1 ]; then
  echo "::error::expected one JavaScript file in site/circuitjs, found $SCRIPTS"
  find site/circuitjs -maxdepth 1 -name '*.js'
  exit 1
fi
if grep -qE 'import\(\s*"\.[^"]*\.js"' site/circuitjs/*.js; then
  echo "::error::the bundle still fetches a chunk at run time"
  exit 1
fi
if grep -qoE '(src|href)="(https?:)?//' site/circuitjs.html; then
  echo "::error::circuitjs.html loads from another host"
  exit 1
fi

# Zip the contents of site/, not the directory itself.
( cd site && zip -qr ../circuitjs-site.zip . )

echo "=== Done: circuitjs-site.zip ($(du -h circuitjs-site.zip | cut -f1)) ==="
