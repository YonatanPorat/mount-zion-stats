#!/bin/bash
# cron: 2 8 * * * run_collect.sh morning ; 0 11 * * * run_collect.sh late ; 0 2 * * * run_collect.sh backfill
MODE="${1:-morning}"
YF=~/claude-home/yahoo-fantasy
REPO=~/claude-home/mount-zion-stats
cd "$REPO" || exit 1
[ -e "$YF/PAUSED" ] && exit 0
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
export GIT_TERMINAL_PROMPT=0
export DISPLAY=:0 XAUTHORITY=/run/user/1000/gdm/Xauthority DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
mkdir -p "$YF/logs"
LOG="$YF/logs/mzs_$(date +%F).log"
echo "=== mzs $MODE $(date -Is)" >> "$LOG"
# Only one Chromium may use the Yahoo profile at a time. Wait (up to 15 min) while the 08:00
# morning summary, autoswap (00:00/01:30) or the nightly run is active, even before it has
# opened Chromium (run_morning.sh can wait up to 10 min for internet first). If still busy, skip.
# Match only the real job processes (their command line starts with the interpreter), not any
# other command that merely mentions these names (2026-12-18: a waiting shell loop did, and the
# 08:02 run skipped).
busy() { pgrep -f '^(/bin/)?(ba)?sh [^ ]*(run_morning|autoswap|run_nightly)\.sh' >/dev/null \
      || pgrep -f '^(timeout [0-9]+ )?python3 [^ ]*(morning|autoswap)\.py' >/dev/null \
      || pgrep -f "^[^ ]*chrom[^ ]* .*--user-data-dir=$YF/profile" >/dev/null; }
for i in $(seq 90); do busy || break; sleep 10; done
if busy; then echo "profile still busy after 15 min, skipped" >> "$LOG"; exit 0; fi
if [ "$MODE" = backfill ]; then ARGS="--backfill 11"; else ARGS="--run $MODE"; fi
flock -w 600 /tmp/yahoo-profile.lock python3 collector/collect.py $ARGS >> "$LOG" 2>&1
