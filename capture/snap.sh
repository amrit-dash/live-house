#!/bin/zsh
# Grab one frame from the iPhone (Continuity Camera) after ~2 s of warm-up -> capture/snap.jpg
cd "$(dirname "$0")"
ffmpeg -hide_banner -loglevel error -y -f avfoundation -framerate 30 -video_size 1920x1080 -pixel_format nv12 \
  -i "${LED_CAMERA:-iPhone Camera}" -vf "select=gte(n\,60)" -frames:v 1 -update 1 snap.jpg && echo "saved $(pwd)/snap.jpg"
