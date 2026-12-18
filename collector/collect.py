#!/usr/bin/env python3
"""Mount Zion stats collector (runs on yoni-ubuntu1, uses the logged-in Yahoo profile).

  collect.py --run morning   08:00 Israel: yesterday's US night, every team page (9 loads)
  collect.py --run late      11:00 Israel: re-load only teams that still had unfinished games
  collect.py --date YYYY-MM-DD --teams 3,7   manual
  collect.py --backfill 11   fill the 11 oldest missing nights since the season start,
                             one page every 30-90 seconds (approved by Yoni 2026-12-16)

Writes docs/data/days/<date>.json and docs/data/index.json in the site repo, then
git commit + push (GitHub Pages serves docs/).

Gentle-mode rules (Yahoo flagged the account once): one page at a time, random
5-15s delays, non-headless user agent, stop immediately on a login page or error,
no retries.
"""
import argparse, datetime as dt, json, os, random, re, subprocess, sys, time
from pathlib import Path
from zoneinfo import ZoneInfo

YF_HOME = Path(os.environ.get("YF_HOME", Path.home() / "claude-home/yahoo-fantasy"))
REPO = Path(os.environ.get("MZS_REPO", Path.home() / "claude-home/mount-zion-stats"))
DATA = REPO / "docs/data"
LEAGUE = 71750
BASE = f"https://basketball.fantasysports.yahoo.com/nba/{LEAGUE}"
# Team ids are not 1-9: Yahoo skipped 3, 8, 11 (seen in the standings / nav links, 2026-12-16).
TEAMS = (1, 2, 4, 5, 6, 7, 9, 10, 12)
SEASON_START = dt.date(2026, 10, 20)  # first night of the 2026-27 NBA season
WEIGHTS = {"pts": 1, "reb": 1, "ast": 1.5, "stl": 2, "blk": 1.5, "to": -2, "fgm": .5, "fga": -.5, "ftm": .5, "fta": -.5}

sys.path.insert(0, str(YF_HOME))
_argv = sys.argv; sys.argv = [sys.argv[0]]
import scrape  # reuse PROFILE, USER_AGENT and the launch settings already proven to work
sys.argv = _argv

# Reads one team page for one date. Columns are found by header text, so a
# change in column order does not break it.
TEAM_JS = r"""() => {
  const norm = s => (s || '').replace(/\s+/g, ' ').trim();
  // The page title is "<league> - <team name> | Fantasy Basketball | Yahoo! Sports"; the team
  // name is the same "Team Name" the standings (and the morning summary) use.
  const title = norm(document.title.split('|')[0]);
  const teamName = title.replace(/^Mount Zion\s+-\s+/, '');
  const out = [];
  for (const table of document.querySelectorAll('table[id^=statTable]')) {
    let heads = [...table.querySelectorAll('thead tr:last-child th')]
      .flatMap(th => Array(th.colSpan || 1).fill(norm(th.innerText)));
    for (const tr of table.querySelectorAll('tbody tr')) {
      const tds = [...tr.querySelectorAll('td')];
      if (!tds.length) continue;
      const a = tr.querySelector('a.name, a[class*=name]');
      if (!a) continue;
      // Other managers' rosters have no "Edit" cell: drop that header so columns line up.
      const hs = tds.length < heads.length ? heads.filter(h => h !== 'Edit') : heads;
      const cell = {}; hs.forEach((h, i) => { if (h && tds[i] && !(h in cell)) cell[h] = norm(tds[i].innerText); });
      const slot = norm((tr.querySelector('.pos-label, [class*=pos-label]') || tds[0]).innerText);
      const tp = [...tr.querySelectorAll('span')].map(s => norm(s.innerText)).find(t => /^[A-Z]{2,4} - /.test(t)) || '';
      const inj = tr.querySelector('[class*=injury], .F-injury');
      const game = [...tr.querySelectorAll('span, a')].map(s => norm(s.innerText))
                     .find(t => /(@|vs) [A-Z]{2,4}$/.test(t) && /\d|Final|Q\d|OT|Half/.test(t)) || '';
      out.push({ slot, name: norm(a.innerText), teampos: tp, status: inj ? norm(inj.innerText) : '',
                 game, text: norm(tr.innerText).slice(0, 200), cell });
    }
  }
  return { teamName, rows: out, url: location.href, login: /login\.yahoo/.test(location.href) };
}"""


def num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def pick(cell, *names):
    for n in names:
        for k, v in cell.items():
            if k.lower() == n.lower():
                return v
    return None


def split_pair(v):
    a, _, b = str(v or "").partition("/")
    return num(a), num(b)


def parse_row(r):
    c = r["cell"]
    nba, pos = r["teampos"].split(" - ", 1) if " - " in r["teampos"] else ("", "")
    fpts = num(pick(c, "Fan Pts", "FanPts", "Pts*"))
    mins = pick(c, "MIN*", "MIN", "Min")
    # Played = minutes shown, or any stat / fantasy points recorded (a few seconds can show as 0:00).
    statcells = [pick(c, k) for k in ("PTS", "REB", "AST", "ST", "BLK", "TO", "FGA", "FTA", "FGM", "FTM")]
    played = (bool(mins) and mins not in ("-", "0", "0:00", "DNP")) \
        or bool(fpts) or any((num(v) or 0) != 0 for v in statcells)
    stats = None
    if played:
        fgm, fga = (num(pick(c, "FGM")), num(pick(c, "FGA"))) if pick(c, "FGM") is not None else split_pair(pick(c, "FGM/A"))
        ftm, fta = (num(pick(c, "FTM")), num(pick(c, "FTA"))) if pick(c, "FTM") is not None else split_pair(pick(c, "FTM/A"))
        stats = {"pts": num(pick(c, "PTS")), "reb": num(pick(c, "REB")), "ast": num(pick(c, "AST")),
                 "stl": num(pick(c, "ST", "STL")), "blk": num(pick(c, "BLK")), "to": num(pick(c, "TO")),
                 "fgm": fgm, "fga": fga, "ftm": ftm, "fta": fta,
                 "tpm": num(pick(c, "3PTM", "3PM")), "min": mins}
        stats = {k: (int(v) if isinstance(v, float) and v.is_integer() else v) for k, v in stats.items()}
        if fpts is None and all(stats.get(k) is not None for k in WEIGHTS):
            fpts = sum(stats[k] * w for k, w in WEIGHTS.items())
    # r["game"] is e.g. "W, 117-113 @ CLE" (final) or "Q4 1:29, 105-118 vs DEN" (in progress).
    game = r.get("game") or ""
    opp = pick(c, "Opp", "Opponent") or ""
    live = bool(re.search(r"\b(Q[1-4]|OT\d?|Half|Halftime|End)\b|\d+:\d\d", game.split(",")[0]))
    final = bool(re.match(r"^[WL]\b", game)) or "Final" in game
    has_game = bool(opp) and opp != "-"
    return {"name": r["name"], "nba": nba.strip(), "pos": pos.strip(), "slot": r["slot"] or "BN",
            "status": r["status"], "opp": opp, "game": game, "played": played,
            "fpts": fpts if played else None, "stats": stats,
            "final": (final and not live) or not has_game}


def is_starter(slot):
    return slot not in ("BN", "IL", "IL+", "IR")


def launch(p):
    """Same launch settings as the other Yahoo scripts (scrape.launch if it exists)."""
    if hasattr(scrape, "launch"):
        return scrape.launch(p)
    # Identical to scrape.py / morning.py: cookies are stored without the GNOME keyring
    # (--password-store=basic, since 2026-12-03), and ads/images are blocked (2026-12-12 hangs).
    os.environ.setdefault("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus")
    ctx = p.chromium.launch_persistent_context(
        scrape.PROFILE, headless=True, user_agent=scrape.USER_AGENT,
        args=["--password-store=basic"])
    ctx.route("**/*", scrape.block_extras)
    return ctx


SAVE_HTML = os.environ.get("MZS_SAVE_HTML")


def fetch(date, team_ids, gap=(5, 15)):
    from playwright.sync_api import sync_playwright
    teams = []
    with sync_playwright() as p:
        ctx = launch(p)
        page = ctx.new_page()
        try:
            for n, t in enumerate(team_ids):
                if n:
                    time.sleep(random.uniform(*gap))
                url = f"{BASE}/{t}/team?date={date}&stat1=S&stat2=D"
                resp = page.goto(url, wait_until="domcontentloaded", timeout=45000)
                if "login.yahoo.com" in page.url:
                    raise SystemExit(f"STOP: login page on team {t} - log in again with open_login_plain.sh")
                if resp is None or resp.status >= 400:
                    raise SystemExit(f"STOP: HTTP {resp.status if resp else '?'} on {url} - no retry")
                page.wait_for_timeout(2500)
                if SAVE_HTML:
                    (Path(SAVE_HTML) / f"team{t}_{date}.html").write_text(page.content())
                res = page.evaluate(TEAM_JS)
                if res["login"] or not res["rows"]:
                    raise SystemExit(f"STOP: team {t} page has no roster (login={res['login']}) {res['url']}")
                players = [parse_row(r) for r in res["rows"]]
                total = round(sum(p["fpts"] or 0 for p in players if is_starter(p["slot"])), 1)
                teams.append({"id": t, "name": res["teamName"], "total": total, "players": players})
                print(f"  team {t} {res['teamName']}: {total}  ({len(players)} players)", flush=True)
        finally:
            ctx.close()
    return teams


def write_day(date, teams, replace_ids=None):
    path = DATA / "days" / f"{date}.json"
    old = json.loads(path.read_text()) if path.exists() else None
    if old and replace_ids:
        keep = [t for t in old["teams"] if t["id"] not in replace_ids]
        teams = sorted(keep + teams, key=lambda t: t["id"])
    final = all(p["final"] for t in teams for p in t["players"])
    now = dt.datetime.now(ZoneInfo("Asia/Jerusalem")).isoformat(timespec="seconds")
    day = {"date": date, "updated": now, "final": final, "teams": teams}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(day, ensure_ascii=False, separators=(",", ":")))
    idx_path = DATA / "index.json"
    idx = json.loads(idx_path.read_text())
    days = sorted({*idx.get("days", []), date})
    names = {t["id"]: t["name"] for t in teams}
    known = {t["id"]: t for t in idx.get("teams", [])}
    for i, nm in names.items():
        known[i] = {"id": i, "name": nm}
    idx.update(days=days, updated=now, teams=[known[k] for k in sorted(known)])
    idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=1))
    return day


def push(msg):
    git = ["git", "-C", str(REPO)]
    subprocess.run(git + ["add", "docs/data"], check=True)
    if subprocess.run(git + ["diff", "--cached", "--quiet"]).returncode == 0:
        print("nothing to push"); return
    subprocess.run(git + ["commit", "-q", "-m", msg], check=True)
    # A failed pull/push (e.g. no network or deploy key) leaves the commit local; the next run pushes it.
    if (subprocess.run(git + ["pull", "-q", "--rebase"]).returncode
            or subprocess.run(git + ["push", "-q"]).returncode):
        print("committed locally, push failed:", msg); return
    print("pushed:", msg)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", choices=["morning", "late"])
    ap.add_argument("--date", help="US night date (YYYY-MM-DD). Default: yesterday in New York time")
    ap.add_argument("--teams", help="comma-separated team ids (default all)")
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--backfill", type=int, metavar="NIGHTS")
    ap.add_argument("--since", help="backfill: only nights from this date on (YYYY-MM-DD)")
    ap.add_argument("--newest-first", action="store_true", help="backfill: most recent missing nights first")
    a = ap.parse_args()
    if (YF_HOME / "PAUSED").exists():
        sys.exit("PAUSED file present")
    if a.backfill:
        have = set(json.loads((DATA / "index.json").read_text()).get("days", []))
        last = dt.datetime.now(ZoneInfo("America/New_York")).date() - dt.timedelta(days=2)
        first = dt.date.fromisoformat(a.since) if a.since else SEASON_START
        todo = [d.isoformat() for d in (first + dt.timedelta(days=i) for i in range((last - first).days + 1))
                if d.isoformat() not in have]
        todo = (todo[::-1] if a.newest_first else todo)[: a.backfill]
        if not todo:
            print("backfill complete"); return
        for n, date in enumerate(todo):
            if n:
                time.sleep(random.uniform(30, 90))
            print(f"backfill {date}", flush=True)
            write_day(date, fetch(date, list(TEAMS), gap=(30, 90)), replace_ids=set(TEAMS))
            if not a.no_push:
                push(f"backfill {date}")
        return
    date = a.date or (dt.datetime.now(ZoneInfo("America/New_York")).date() - dt.timedelta(days=1)).isoformat()
    ids = [int(x) for x in a.teams.split(",")] if a.teams else list(TEAMS)
    if a.run == "late":
        path = DATA / "days" / f"{date}.json"
        if not path.exists():
            print("no morning file, doing a full run")
        else:
            day = json.loads(path.read_text())
            ids = [t["id"] for t in day["teams"] if not all(p["final"] for p in t["players"])]
            fixed = refetch_mismatches(date, a.no_push)
            if not ids:
                print("all games were final at 08:00, no Yahoo loads needed" + (" for the night" if fixed else "")); return
    print(f"{date}: loading teams {ids}", flush=True)
    teams = fetch(date, ids)
    day = write_day(date, teams, replace_ids=set(ids))
    if a.run == "morning":
        reconcile(date, {t["id"] for t in day["teams"] if all(p["final"] for p in t["players"])})
    if not a.no_push:
        push(f"data {date} ({a.run or 'manual'}{'' if day['final'] else ', partial'})")


# ---------- reconciliation with Yahoo's official season totals ----------
# morning.py (08:00) loads the standings page anyway and saves every team's season total in
# morning_totals.json under the US night date. No extra Yahoo loads are needed to compare.
MORNING_TOTALS = YF_HOME / "morning_totals.json"


def our_totals():
    tot = {}
    for f in (DATA / "days").glob("*.json"):
        for t in json.loads(f.read_text())["teams"]:
            tot[t["id"]] = round(tot.get(t["id"], 0) + (t["total"] or 0), 1)
    return tot


def reconcile(date, final_ids):
    """Save Yahoo's season totals in index.json "standings" and flag teams that differ.
    Only teams whose games were all final at 08:00 are checked (otherwise Yahoo's 08:00
    total holds a partial night and a difference is expected)."""
    try:
        yahoo = json.loads(MORNING_TOTALS.read_text()).get(date)
    except (OSError, ValueError):
        yahoo = None
    if not yahoo:
        print(f"reconcile: no Yahoo season totals for {date} in morning_totals.json"); return
    ours = our_totals()
    rows = []
    for tid, v in sorted(yahoo.items(), key=lambda kv: int(kv[0])):
        tid = int(tid); off = round(v["total"] - ours.get(tid, 0), 1)
        rows.append({"id": tid, "points": v["total"], "asof": date,
                     "diff": off if tid in final_ids else None})
    idx_path = DATA / "index.json"; idx = json.loads(idx_path.read_text())
    idx["standings"] = rows
    idx_path.write_text(json.dumps(idx, ensure_ascii=False, indent=1))
    bad = [(r["id"], r["diff"]) for r in rows if r["diff"]]
    print("reconcile:", "all checked teams match Yahoo" if not bad else f"differences vs Yahoo (team, Yahoo minus ours): {bad}", flush=True)


def refetch_mismatches(date, no_push):
    """11:00 run: for a team that differed from Yahoo at 08:00, reload its last 3 nights
    before `date` (max 3 pages per team) to pick up Yahoo stat corrections."""
    idx = json.loads((DATA / "index.json").read_text())
    bad = [r for r in idx.get("standings", []) if r.get("asof") == date and r.get("diff")]
    if not bad:
        return False
    d0 = dt.date.fromisoformat(date)
    for r in bad:
        tid = r["id"]
        for k in (1, 2, 3):
            night = (d0 - dt.timedelta(days=k)).isoformat()
            if not (DATA / "days" / f"{night}.json").exists():
                continue
            old = next((t["total"] for t in json.loads((DATA / "days" / f"{night}.json").read_text())["teams"] if t["id"] == tid), None)
            time.sleep(random.uniform(5, 15))
            new = fetch(night, [tid])
            write_day(night, new, replace_ids={tid})
            print(f"reconcile: team {tid} {night}: {old} -> {new[0]['total']}", flush=True)
            if new[0]["total"] != old:
                break  # found the corrected night
        off = round(r["points"] - our_totals().get(tid, 0), 1)
        print(f"reconcile: team {tid} now {'matches Yahoo' if not off else f'still differs by {off}'}", flush=True)
        r["diff"] = off
    idx = json.loads((DATA / "index.json").read_text())
    idx["standings"] = [next((b for b in bad if b["id"] == s["id"]), s) for s in idx.get("standings", [])]
    (DATA / "index.json").write_text(json.dumps(idx, ensure_ascii=False, indent=1))
    if not no_push:
        push(f"reconcile stat corrections before {date}")
    return True


if __name__ == "__main__":
    main()
