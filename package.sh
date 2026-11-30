#!/usr/bin/env bash
set -euo pipefail

root="$(cd -- "$(dirname -- "$0")" && pwd)"
metadata="$root/metadata.json"

python3 - "$metadata" <<'PY'
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse

metadata = json.loads(Path(sys.argv[1]).read_text())
required = ("uuid", "name", "description", "shell-version", "url")
missing = [key for key in required if not metadata.get(key)]
if missing:
    raise SystemExit("Missing required metadata: " + ", ".join(missing))
if not re.fullmatch(r"[A-Za-z0-9._-]+@[A-Za-z0-9._-]+", metadata["uuid"]):
    raise SystemExit("UUID must use extension-id@namespace format")
url = urlparse(metadata["url"])
if url.scheme != "https" or not url.netloc:
    raise SystemExit("Metadata url must be a public HTTPS project URL")
if not isinstance(metadata["shell-version"], list) or not metadata["shell-version"]:
    raise SystemExit("shell-version must be a non-empty list")
PY

for file in extension.js displays.js brightnessQueue.js stylesheet.css LICENSE; do
    [[ -f "$root/$file" ]] || { echo "Missing package file: $file" >&2; exit 1; }
done

output_dir="$root/dist"
mkdir -p "$output_dir"
archive="$output_dir/$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["uuid"])' "$metadata").zip"
rm -f "$archive"
python3 - "$root" "$archive" <<'PY'
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile

root, archive = Path(sys.argv[1]), Path(sys.argv[2])
files = ("metadata.json", "extension.js", "displays.js", "brightnessQueue.js", "stylesheet.css", "LICENSE")
with ZipFile(archive, "w", ZIP_DEFLATED) as bundle:
    for name in files:
        bundle.write(root / name, name)
print(archive)
PY
