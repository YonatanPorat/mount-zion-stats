#!/bin/bash
# cron: 2 8 * * * run_collect.sh morning ; 0 11 * * * run_collect.sh late ; 0 2 * * * run_collect.sh backfill
MODE="${1:-morning}"
YF=~/claude-home/yahoo-fantasy
REPO=~/claude-home/mount-zion-stats
cd "$REPO" || exit 1
[ -e "$YF/PAUSED" ] && exit 0
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"
export DISPLAY=:0 XAUTHORITY=/run/user/1000/gdm/Xauthority DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus
mkdir -p "$YF/logs"
LOG="$YF/logs/mzs_$(date +%F).log"
# Only one Chromium may use the Yahoo profile at a time: wait (up to 10 min) for the 08:00 morning summary to finish.
for i in $(seq 60); do pgrep -f "$YF/profile" >/dev/null || break; sleep 10; done
echo "=== mzs $MODE $(date -Is)" >> "$LOG"
if [ "$MODE" = backfill ]; then ARGS="--backfill 8"; else ARGS="--run $MODE"; fi
flock -w 600 /tmp/yahoo-profile.lock python3 collector/collect.py $ARGS >> "$LOG" 2>&1
