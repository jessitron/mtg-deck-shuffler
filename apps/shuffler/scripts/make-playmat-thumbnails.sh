#!/usr/bin/env bash
# Regenerate the /prepare picker's playmat thumbnails. Swatches are 96px wide; 192 covers 2x screens.
# Needs cwebp (brew install webp).
set -euo pipefail
cd "$(dirname "$0")/../public/images/playmats"
mkdir -p thumbnails
for mat in *.png *.jpg *.jpeg *.webp; do
  [ -e "$mat" ] || continue
  cwebp -quiet -q 80 -resize 192 0 "$mat" -o "thumbnails/${mat%.*}.webp"
done
