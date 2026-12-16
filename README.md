# Mount Zion · league stats

Public stats site for the Yahoo Fantasy NBA league "Mount Zion" (league 71750).

- `docs/` is the site (GitHub Pages, static HTML/CSS/JS, no build step). It reads `docs/data/index.json` and `docs/data/days/<date>.json`.
- `collector/` runs on the home Ubuntu machine, which has the logged-in Yahoo browser profile. At 08:00 it reads every team's page for last night (9 page loads, 5-15 s apart) and pushes the JSON. At 11:00 it reloads only the teams whose games were not final yet.
- `tools/make_demo_data.py` writes fake data in the same format, for previewing the site locally.

## Day file format

```json
{"date": "2026-12-15", "updated": "...", "final": true,
 "teams": [{"id": 7, "name": "...", "total": 51.5,
   "players": [{"name": "...", "nba": "SAS", "pos": "PG,SG", "slot": "G", "fpts": 37.0, "played": true,
                "stats": {"pts": 22, "reb": 6, "ast": 7, "stl": 1, "blk": 0, "to": 2, "fgm": 9, "fga": 17, "ftm": 3, "fta": 4, "tpm": 1, "min": "34"}}]}]}
```

`slot` is the fantasy slot (G, F, C, BN, IL). Only non-bench slots count toward `total`.
