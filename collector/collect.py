#!/usr/bin/env python3
"""Mount Zion stats collector (runs on yoni-ubuntu1, uses the logged-in Yahoo profile).

  collect.py --run morning   08:00 Israel: yesterday's US night, every team page (9 loads)
  collect.py --run late      11:00 Israel: re-load only teams that still had unfinished games
  collect.py --date YYYY-MM-DD --teams 3,7   manual
  collect.py --backfill 4    fill the 4 oldest missing nights since the season start,
                             one page every 1-3 minutes (approved by Yoni 2026-12-16)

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
TEAMS = range(1, 10)  # 9 teams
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
  const teamName = norm((document.querySelector('.Navtarget .team-name, [class*=team-name], .Z-1 a') || {}).innerText)
                || norm(document.title.split('|')[0]);
  const out = [];
  for (const table of document.querySelectorAll('table[id^=statTable]')) {
    const heads = [...table.querySelectorAll('thead tr:last-child th')].map(th => norm(th.innerText));
    for (const tr of table.querySelectorAll('tbody tr')) {
      const tds = [...tr.querySelectorAll('td')];
      if (!tds.length) continue;
      const a = tr.querySelector('a.name, a[class*=name]');
      if (!a) continue;
      const cell = {}; heads.forEach((h, i) => { if (tds[i]) cell[h] = norm(tds[i].innerText); });
      const sel = tr.querySelector('select');
      const slot = sel ? sel.value : norm((tr.querySelector('.pos-label, [class*=pos-label]') || tds[0]).innerText);
      const tp = [...tr.querySelectorAll('span')].map(s => norm(s.innerText)).find(t => / - /.test(t)) || '';
      const inj = tr.querySelector('[class*=injury], .F-injury');
      out.push({ slot, name: norm(a.innerText), teampos: tp, status: inj ? norm(inj.innerText) : '',
                 text: norm(tr.innerText).slice(0, 200), cell });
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


def parse_row(r):
    c = r["cell"]
    nba, pos = (r["teampos"].split(" - ", 1) + [""])[:2] if " - " in r["teampos"] else ("", "")
    fpts = num(pick(c, "Fan Pts", "FanPts", "Pts*"))
    fg = pick(c, "FGM/A", "FGM/FGA") or ""
    ft = pick(c, "FTM/A", "FTM/FTA") or ""
    mins = pick(c, "Min", "MIN")
    played = bool(mins) and mins not in ("-", "0", "0:00", "DNP")
    stats = None
    if played:
        fgm, fga = (fg.split("/") + ["", ""])[:2]
        ftm, fta = (ft.split("/") + ["", ""])[:2]
        stats = {"pts": num(pick(c, "PTS")), "reb": num(pick(c, "REB")), "ast": num(pick(c, "AST")),
                 "stl": num(pick(c, "ST", "STL")), "blk": num(pick(c, "BLK")), "to": num(pick(c, "TO")),
                 "fgm": num(fgm), "fga": num(fga), "ftm": num(ftm), "fta": num(fta),
                 "tpm": num(pick(c, "3PTM", "3PM")), "min": mins}
        stats = {k: (int(v) if isinstance(v, float) and v.is_integer() else v) for k, v in stats.items()}
        if fpts is None and all(stats.get(k) is not None for k in WEIGHTS):
            fpts = sum(stats[k] * w for k, w in WEIGHTS.items())
    game = pick(c, "Opp", "Opponent", "Status") or ""
    final = played and not re.search(r"\b(Q[1-4]|OT|Half|Halftime|\d+:\d\d\s*(1st|2nd|3rd|4th))\b", r["text"])
    return {"name": r["name"], "nba": nba.strip(), "pos": pos.strip(), "slot": r["slot"] or "BN",
            "status": r["status"], "game": game, "played": played,
            "fpts": fpts if played else None, "stats": stats, "final": final or not played}


def is_starter(slot):
    return slot not in ("BN", "IL", "IL+", "IR")


def launch(p):
    """Same launch settings as the other Yahoo scripts (scrape.launch if it exists)."""
    if hasattr(scrape, "launch"):
        return scrape.launch(p)
    os.environ.setdefault("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus")
    return p.chromium.launch_persistent_context(scrape.PROFILE, headless=True, user_agent=scrape.USER_AGENT)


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
                page.goto(f"{BASE}/{t}/team?date={date}&stat1=S&stat2=D", wait_until="domcontentloaded", timeout=45000)
                page.wait_for_timeout(2500)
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
    subprocess.run(git + ["pull", "-q", "--rebase"], check=True)
    subprocess.run(git + ["push", "-q"], check=True)
    print("pushed:", msg)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", choices=["morning", "late"])
    ap.add_argument("--date", help="US night date (YYYY-MM-DD). Default: yesterday in New York time")
    ap.add_argument("--teams", help="comma-separated team ids (default all)")
    ap.add_argument("--no-push", action="store_true")
    ap.add_argument("--backfill", type=int, metavar="NIGHTS")
    a = ap.parse_args()
    if (YF_HOME / "PAUSED").exists():
        sys.exit("PAUSED file present")
    if a.backfill:
        have = set(json.loads((DATA / "index.json").read_text()).get("days", []))
        last = dt.datetime.now(ZoneInfo("America/New_York")).date() - dt.timedelta(days=2)
        todo = [d.isoformat() for d in (SEASON_START + dt.timedelta(days=i) for i in range((last - SEASON_START).days + 1))
                if d.isoformat() not in have][: a.backfill]
        if not todo:
            print("backfill complete"); return
        for n, date in enumerate(todo):
            if n:
                time.sleep(random.uniform(60, 180))
            print(f"backfill {date}", flush=True)
            write_day(date, fetch(date, list(TEAMS), gap=(60, 180)), replace_ids=set(TEAMS))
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
            if not ids:
                print("all games were final at 08:00, no Yahoo loads needed"); return
    print(f"{date}: loading teams {ids}", flush=True)
    teams = fetch(date, ids)
    day = write_day(date, teams, replace_ids=set(ids))
    if not a.no_push:
        push(f"data {date} ({a.run or 'manual'}{'' if day['final'] else ', partial'})")


if __name__ == "__main__":
    main()
