#!/bin/bash
set -euo pipefail

repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo"
exec 9>"$repo/.git/hktv-update.lock"
if ! flock -n 9; then
  echo "[$(date -Is)] update already running" >&2
  exit 1
fi
echo "[$(date -Is)] update started"

fetch_status=0
npm run fetch-data || fetch_status=$?
# fetch-data exit codes: 0 = clean, 2 = partial update (new data written,
# publish then alert), 1 = all sources failed / nothing written. On 1 keep
# the live export and out.previous untouched instead of rebuilding (M-07).
if [ "$fetch_status" -ne 0 ] && [ "$fetch_status" -ne 2 ]; then
  echo "[$(date -Is)] fetch failed (exit $fetch_status) with no new data; keeping existing export" >&2
  exit "$fetch_status"
fi

stage=$(mktemp -d "$repo/../.hktv-build.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -a app lib public scripts tests next.config.ts package.json package-lock.json postcss.config.mjs tsconfig.json "$stage/"
cp -al node_modules "$stage/"
(cd "$stage" && HKTV_REQUIRE_TODAY=1 node --test tests/*.test.mjs)
(cd "$stage" && npm run build)
test -s "$stage/out/index.html"
test -s "$stage/out/data/index.json"

python3 - "$stage/out" "$repo/out" <<'PYTHON'
import ctypes
import errno
import os
import re
from datetime import datetime
from pathlib import Path
import shutil
import sys
from uuid import uuid4

staged, live = map(Path, sys.argv[1:])
if not live.exists():
    staged.rename(live)
    sys.exit(0)

# Linux RENAME_EXCHANGE swaps both paths atomically while http.server keeps
# opening files through the same live directory path.
libc = ctypes.CDLL(None, use_errno=True)
renameat2 = libc.renameat2
renameat2.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint)
previous = live.with_name("out.previous")
previous.mkdir(exist_ok=True)
backup = previous / f"{datetime.now().astimezone():%Y-%m-%d_%H%M%S}-{uuid4().hex[:8]}"
staged.rename(backup)
if renameat2(-100, os.fsencode(backup), -100, os.fsencode(live), 2):
    error = ctypes.get_errno() or errno.EIO
    backup.rename(staged)
    raise OSError(error, os.strerror(error))
print(f"Previous export: {backup}", flush=True)
for old in previous.iterdir():
    if old != backup and re.fullmatch(r"\d{4}-\d{2}-\d{2}_\d{6}-[a-f0-9]{8}", old.name) and old.is_dir() and not old.is_symlink():
        shutil.rmtree(old)
PYTHON

echo "[$(date -Is)] update published (fetch exit $fetch_status)"
exit "$fetch_status"
