#!/bin/sh
# Render each narration line with a macOS voice; print durations. Draft voice; replace with a human take if available.
set -eu
OUT=${1:?output directory}
mkdir -p "$OUT"
python3 - "$OUT" <<'PY'
import json, subprocess, sys
out = sys.argv[1]
spec = json.load(open('scripts/video/narration.json'))
durations = {}
for scene in spec['scenes']:
    path = f"{out}/{scene['id']}.aiff"
    subprocess.run(['say', '-v', spec['voice'], '-r', '175', '-o', path, scene['text']], check=True)
    info = subprocess.run(['afinfo', path], capture_output=True, text=True).stdout
    seconds = float(next(line.split(':')[1].split()[0] for line in info.splitlines() if 'estimated duration' in line))
    durations[scene['id']] = round(seconds, 2)
json.dump(durations, open(f'{out}/durations.json', 'w'), indent=1)
print(durations, 'total', round(sum(durations.values()), 1))
PY
