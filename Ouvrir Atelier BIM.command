#!/bin/bash
set -euo pipefail
shopt -s nullglob

atelier_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
framework=${ATELIER_SKETCHUP_SDK:-}
if [[ -z "$framework" ]]; then
  candidates=(/Applications/Maxon\ Cinema\ 4D\ */resource/modules/io_skp/Framework/SketchUpAPI.framework)
  if (( ${#candidates[@]} > 0 )); then
    framework=${candidates[${#candidates[@]} - 1]}
  fi
fi

exec "$atelier_dir/cad/macos/atelier-local" "$atelier_dir" "$framework"
