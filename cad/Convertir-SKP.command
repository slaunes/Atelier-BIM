#!/bin/bash
set -euo pipefail
shopt -s nullglob

cad_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
if (( $# != 0 && $# != 2 )); then
  printf 'Utilisation : %s <source.skp> <destination.obj>\n' "$0" >&2
  exit 2
fi

framework=${ATELIER_SKETCHUP_SDK:-}
if [[ -z "$framework" ]]; then
  installed=(/Applications/Maxon\ Cinema\ 4D\ */resource/modules/io_skp/Framework/SketchUpAPI.framework)
  if (( ${#installed[@]} > 0 )); then
    framework=${installed[${#installed[@]} - 1]}
  fi
fi
if [[ ! -f "$framework/Versions/A/SketchUpAPI" ]]; then
  printf 'SDK SketchUp introuvable. Consultez cad/README.md pour indiquer son emplacement.\n' >&2
  exit 1
fi

if (( $# == 0 )); then
  source_file=$(osascript -e 'try' -e 'POSIX path of (choose file with prompt "Sélectionnez le fichier SketchUp (.skp) à convertir.")' -e 'on error number -128' -e 'return ""' -e 'end try')
  [[ -n "$source_file" ]] || exit 0
  base_name=$(basename -- "$source_file")
  destination=$(osascript - "${base_name%.*}.obj" <<'APPLESCRIPT'
on run argv
    try
        return POSIX path of (choose file name with prompt "Enregistrez le modèle converti pour Atelier BIM." default name (item 1 of argv))
    on error number -128
        return ""
    end try
end run
APPLESCRIPT
  )
  [[ -n "$destination" ]] || exit 0
else
  source_file=$1
  destination=$2
fi

case "$source_file" in
  *.[sS][kK][pP]) ;;
  *) printf 'Choisissez un fichier SKP.\n' >&2; exit 2 ;;
esac
case "$destination" in
  *.[oO][bB][jJ]) ;;
  *) destination="$destination.obj" ;;
esac

# Convert beside the destination, and only replace it if conversion succeeds.
destination_dir=$(cd -- "$(dirname -- "$destination")" && pwd -P)
destination="$destination_dir/$(basename -- "$destination")"
scratch=$(mktemp -d "$destination_dir/.atelier-skp.XXXXXXXX")
trap 'rm -f -- "$scratch/result.obj"; rmdir -- "$scratch"' EXIT
DYLD_FRAMEWORK_PATH="$(dirname -- "$framework")" \
DYLD_LIBRARY_PATH="$framework/Versions/A/Libraries" \
  "$cad_dir/macos/skp-to-obj" "$source_file" "$scratch/result.obj"
mv -f -- "$scratch/result.obj" "$destination"
printf 'Ouvrez ce fichier dans Atelier BIM : %s\n' "$destination"
if (( $# == 0 )); then
  open -R "$destination"
fi
