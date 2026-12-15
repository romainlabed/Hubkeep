#!/usr/bin/env bash
# Turn the clips recorded by record.mjs into README GIFs and PNG stills in docs/media. usage: make-gifs.sh <record out dir>
set -euo pipefail
src=$1; dst=$(cd "$(dirname "$0")/../.." && pwd)/docs/media
mkdir -p "$dst"
for d in "$src"/*/; do
  name=$(basename "$d")
  (cd "$d" && ffmpeg -loglevel error -y -f concat -safe 0 -i frames.txt \
    -vf "fps=14,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" \
    "$dst/$name.gif")
  echo "$name.gif $(du -h "$dst/$name.gif" | cut -f1)"
done
for f in "$src"/*.png; do
  ffmpeg -loglevel error -y -i "$f" -vf "scale=1280:-1:flags=lanczos" "$dst/$(basename "$f")"
done
