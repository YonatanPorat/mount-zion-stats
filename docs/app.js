"use strict";
/* Mount Zion league stats. Reads data/index.json + data/days/<date>.json (written by the collector). */

const STATE = { index: null, days: [], byDate: {}, teams: {}, curDay: null, curWeek: null, focus: null, sortKey: "total", shown: 40 };
const HEB_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NBA_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/* ---------- tiny DOM helpers (names are untrusted: always textContent) ---------- */
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const SVGNS = "http://www.w3.org/2000/svg";
function sv(tag, attrs, text) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}
const $ = (id) => document.getElementById(id);
const fmt = (x) => (x == null ? "—" : (Math.round(x * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 }));
const parseD = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const isoD = (dt) => dt.toISOString().slice(0, 10);
const dShort = (s) => { const d = parseD(s); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const dLong = (s) => { const d = parseD(s); return `${NBA_DAYS[d.getUTCDay()]} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`; };
const isStarter = (p) => p.slot && p.slot !== "BN" && p.slot !== "IL" && p.slot !== "IR";
const teamColor = (id) => { const ids = Object.keys(STATE.teams).map(Number).sort((a, b) => a - b); return `var(--c${(ids.indexOf(id) % 9) + 1})`; };
function avatar(id, cls) {
  const m = (STATE.managers || {})[id];
  if (!m || !m.photo) return null;
  return el("img", { class: "av" + (cls ? " " + cls : ""), src: m.photo, alt: m.manager || "", title: m.manager || "", loading: "lazy" });
}
const managerName = (id) => ((STATE.managers || {})[id] || {}).manager || "";
const teamName = (id) => (STATE.teams[id] ? STATE.teams[id].name : `Team ${id}`);

/* ---------- tooltip ---------- */
const tip = $("tip");
function showTip(evt, title, rows) {
  tip.replaceChildren();
  if (title) tip.append(el("div", { class: "tt", text: title }));
  for (const r of rows) {
    const row = el("div", { class: "row" });
    const left = el("span");
    if (r.color) left.append(el("span", { class: "key", style: `background:${r.color}` }));
    left.append(document.createTextNode(r.label));
    row.append(left, el("b", { text: r.value }));
    tip.append(row);
  }
  tip.hidden = false;
  moveTip(evt);
}
function moveTip(evt) {
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = evt.clientX + pad, y = evt.clientY + pad;
  if (x + w > innerWidth - 8) x = evt.clientX - w - pad;
  if (y + h > innerHeight - 8) y = evt.clientY - h - pad;
  tip.style.left = Math.max(8, x) + "px"; tip.style.top = Math.max(8, y) + "px";
}
let tipTimer = null;
const hideTip = () => { tip.hidden = true; clearTimeout(tipTimer); };
// Touch screens have no "pointer leave": close the tooltip on scroll, on any tap, and after a few seconds.
addEventListener("scroll", hideTip, { passive: true });
addEventListener("touchstart", hideTip, { passive: true, capture: true });
addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse" && !tip.hidden) { clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 2500); } });

/* ---------- data ---------- */
async function load() {
  if (window.MZS_INLINE) { return ingest(window.MZS_INLINE.index, window.MZS_INLINE.days); }
  const bust = "?t=" + Date.now();
  const idx = await (await fetch("data/index.json" + bust)).json();
  const days = await Promise.all(idx.days.map((d) => fetch(`data/days/${d}.json${bust}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)));
  ingest(idx, days);
  try { STATE.managers = await (await fetch("data/managers.json" + bust)).json(); } catch (e) { STATE.managers = {}; }
}
function ingest(idx, days) {
  STATE.index = idx;
  for (const t of idx.teams) STATE.teams[t.id] = t;
  STATE.days = days.filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  for (const d of STATE.days) {
    STATE.byDate[d.date] = d;
    for (const t of d.teams) {
      t.total = t.total ?? t.players.filter(isStarter).reduce((s, p) => s + (p.fpts || 0), 0);
      t.bench = t.players.filter((p) => !isStarter(p) && p.slot !== "IL" && p.slot !== "IR").reduce((s, p) => s + (p.fpts || 0), 0);
      if (!STATE.teams[t.id]) STATE.teams[t.id] = { id: t.id, name: t.name };
    }
  }
}

/* Fantasy weeks run Monday to Sunday. */
function weekKey(dateStr) {
  const d = parseD(dateStr); const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow); return isoD(d);
}
function weeks() {
  const map = new Map();
  for (const d of STATE.days) { const k = weekKey(d.date); if (!map.has(k)) map.set(k, []); map.get(k).push(d); }
  const keys = [...map.keys()].sort();
  // Fantasy week 1 is the week of the season opener (Mon 2026-10-19).
  const w1 = parseD(STATE.index.league.week1 || "2026-10-19");
  return keys.map((k) => ({ key: k, num: Math.round((parseD(k) - w1) / 604800000) + 1, days: map.get(k) }));
}
function weekTotals(w) {
  const tot = {};
  for (const d of w.days) for (const t of d.teams) tot[t.id] = (tot[t.id] || 0) + t.total;
  return Object.entries(tot).map(([id, v]) => ({ id: +id, v })).sort((a, b) => b.v - a.v);
}
function allPerformances() {
  const out = [];
  for (const d of STATE.days) for (const t of d.teams) for (const p of t.players) if (p.fpts != null && p.played !== false) out.push({ ...p, date: d.date, team: t.id });
  return out;
}

/* ---------- reusable horizontal bar list ---------- */
function barList(container, items, opts = {}) {
  container.replaceChildren();
  if (!items.length) { container.append(el("div", { class: "empty", text: "No data yet" })); return; }
  const max = Math.max(...items.map((i) => i.v), 1);
  items.forEach((it, i) => {
    const row = el("div", { class: "bar-row" + (opts.onClick ? " click" : "") + (opts.selected === it.id ? " sel" : ""), tabindex: opts.onClick ? 0 : null, role: opts.onClick ? "button" : null });
    const name = el("div", { class: "bar-name" }, el("span", { class: "rk", text: i + 1 }), opts.noAvatar ? null : avatar(it.id, "sm"), el("span", { text: it.label }));
    const fill = el("div", { class: "bar-fill" + (i === 0 && it.v > 0 ? " lead" : ""), style: `width:${Math.max(0.5, (it.v / max) * 82)}%` });
    row.append(name, el("div", { class: "bar-track" }, fill, el("span", { class: "bar-val", text: (opts.valFmt || fmt)(it.v) })));
    if (opts.tip) {
      row.addEventListener("pointermove", (e) => showTip(e, it.label, opts.tip(it)));
      row.addEventListener("pointerleave", hideTip);
    }
    if (opts.onClick) {
      row.addEventListener("click", () => opts.onClick(it));
      row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); opts.onClick(it); } });
    }
    container.append(row);
  });
}
function tile(k, v, w, s, hot, teamId) {
  const ph = teamId != null ? avatar(teamId, "tile-ph") : null;
  return el("div", { class: "tile" + (hot ? " hot" : "") + (ph ? " has-ph" : "") }, ph, el("div", { class: "k", text: k }), el("div", { class: "v", text: v }), w ? el("div", { class: "w", text: w }) : null, s ? el("div", { class: "s", text: s }) : null);
}
function statLine(st) {
  if (!st) return "";
  const parts = [`${st.pts} pts`, `${st.reb} reb`, `${st.ast} ast`];
  if (st.stl) parts.push(`${st.stl} stl`);
  if (st.blk) parts.push(`${st.blk} blk`);
  if (st.to) parts.push(`${st.to} to`);
  return parts.join(" · ");
}

/* ---------- NIGHT ---------- */
function renderNight() {
  const d = STATE.byDate[STATE.curDay];
  const dates = STATE.days.map((x) => x.date);
  const i = dates.indexOf(STATE.curDay);
  $("prev-day").disabled = i <= 0; $("next-day").disabled = i >= dates.length - 1;
  $("day-select").value = STATE.curDay;
  $("night-title").textContent = dLong(STATE.curDay);
  $("partial-note").hidden = !(d && d.final === false);
  $("roster-card").hidden = true;
  if (!d) return;
  const ranked = [...d.teams].sort((a, b) => b.total - a.total);
  const perfs = d.teams.flatMap((t) => t.players.filter((p) => p.fpts != null && p.played !== false).map((p) => ({ ...p, team: t.id }))).sort((a, b) => b.fpts - a.fpts);
  const starterPerfs = perfs.filter(isStarter);
  const benchBest = [...d.teams].sort((a, b) => b.bench - a.bench)[0];
  const leader = ranked[0], best = perfs[0];
  const tiles = $("night-tiles"); tiles.replaceChildren(
    tile("Top team of the night", fmt(leader.total), leader.name, ranked[1] ? `${fmt(leader.total - ranked[1].total)} ahead of 2nd place` : "", true, leader.id),
    best ? tile("Player of the night", fmt(best.fpts), best.name, `${teamName(best.team)} · ${statLine(best.stats)}`, false, best.team) : tile("Player of the night", "—"),
    tile("Team average", fmt(ranked.reduce((s, t) => s + t.total, 0) / ranked.length), `${starterPerfs.length} starters played`, ""),
    benchBest && benchBest.bench > 0 ? tile("Left on the bench", fmt(benchBest.bench), benchBest.name, "points scored by benched players", false, benchBest.id) : tile("Left on the bench", "0", "Nobody", "")
  );
  barList($("night-bars"), ranked.map((t) => ({ id: t.id, label: t.name, v: t.total, t })), {
    onClick: (it) => openRoster(d, it.t),
    tip: (it) => [{ label: "Starters", value: fmt(it.t.total) }, { label: "Bench", value: fmt(it.t.bench) }, { label: "Starters who played", value: String(it.t.players.filter((p) => isStarter(p) && p.played !== false && p.fpts != null).length) }],
  });
  const top = $("night-top"); top.replaceChildren();
  for (const p of perfs.slice(0, 10)) {
    const nm = el("div", {}, el("span", { class: "pn", text: p.name }), isStarter(p) ? null : el("span", { class: "bn-tag", text: "bench" }));
    top.append(el("li", {}, el("div", {}, nm, el("div", { class: "pm", text: `${teamName(p.team)} · ${p.nba || ""} · ${statLine(p.stats)}` })), el("span", { class: "pv", text: fmt(p.fpts) })));
  }
  if (!perfs.length) top.append(el("li", { class: "empty", text: "No games this night" }));
}
function openRoster(day, t) {
  $("roster-card").hidden = false;
  $("roster-title").replaceChildren(avatar(t.id, "sm") || "", ` ${t.name} · ${fmt(t.total)} pts`);
  const tb = $("roster-table"); tb.replaceChildren();
  tb.append(el("thead", {}, el("tr", {}, ["Slot", "Player", "NBA", "Fan Pts", "PTS", "REB", "AST", "STL", "BLK", "TO", "FG", "FT"].map((h, i) => el("th", { class: i >= 3 ? "num" : null, text: h })))));
  const body = el("tbody");
  const order = { G: 0, PG: 0, SG: 0, F: 1, SF: 1, PF: 1, C: 2, UTIL: 3, BN: 4, IL: 5, IR: 5 };
  const ps = [...t.players].sort((a, b) => (order[a.slot] ?? 4) - (order[b.slot] ?? 4) || (b.fpts ?? -99) - (a.fpts ?? -99));
  let prevStarter = true;
  for (const p of ps) {
    const st = p.stats || {}; const starter = isStarter(p);
    const cls = [starter ? "" : "bench", prevStarter && !starter ? "sep" : ""].join(" ").trim();
    prevStarter = starter;
    const n = (v) => el("td", { class: "num", text: p.stats ? v ?? "—" : "—" });
    body.append(el("tr", { class: cls || null },
      el("td", {}, el("span", { class: "slot" + (starter ? " st" : ""), text: p.slot })),
      el("td", { text: p.name }), el("td", { text: p.nba || "" }),
      el("td", { class: "num big", text: p.fpts == null ? (p.played === false ? "DNP" : "—") : fmt(p.fpts) }),
      n(st.pts), n(st.reb), n(st.ast), n(st.stl), n(st.blk), n(st.to),
      el("td", { class: "num", text: p.stats ? `${st.fgm}/${st.fga}` : "—" }), el("td", { class: "num", text: p.stats ? `${st.ftm}/${st.fta}` : "—" })));
  }
  tb.append(body);
  $("roster-card").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ---------- morning intro: last night's winner gets the crown ---------- */
function showIntro() {
  const d = STATE.days[STATE.days.length - 1]; if (!d) return;
  const top = [...d.teams].sort((a, b) => b.total - a.total);
  if (!top[0] || top[0].total <= 0) return;
  const key = "mzs-intro-" + d.date;
  try { if (localStorage.getItem(key) && !location.hash.includes("intro")) return; localStorage.setItem(key, "1"); } catch (e) { /* no storage: show it */ }
  const w = top[0]; const ph = avatar(w.id, "intro-ph");
  const confetti = el("div", { class: "confetti", "aria-hidden": "true" });
  const cols = ["#e76624", "#338ced", "#f2b33d", "#00a888", "#e24d8b", "#9887ef"];
  for (let i = 0; i < 46; i++) confetti.append(el("i", { style: `left:${Math.random() * 100}%;background:${cols[i % cols.length]};animation-delay:${(Math.random() * 0.9).toFixed(2)}s;animation-duration:${(1.8 + Math.random() * 1.4).toFixed(2)}s;transform:rotate(${Math.random() * 360}deg)` }));
  const ov = el("div", { class: "intro", role: "dialog", "aria-label": "Winner of the night" }, confetti,
    el("div", { class: "intro-card" },
      el("div", { class: "intro-k", text: `King of ${dLong(d.date)}` }),
      el("div", { class: "intro-pic" }, el("div", { class: "crown", text: "👑", "aria-hidden": "true" }), ph || el("div", { class: "av intro-ph" })),
      el("div", { class: "intro-name", text: managerName(w.id) || w.name }),
      el("div", { class: "intro-team", text: w.name }),
      el("div", { class: "intro-pts", text: `${fmt(w.total)} pts` }),
      top[1] ? el("div", { class: "intro-sub", text: `${fmt(w.total - top[1].total)} ahead of ${top[1].name}` }) : null));
  const close = () => { ov.classList.add("out"); setTimeout(() => ov.remove(), 600); };
  ov.addEventListener("click", close); addEventListener("keydown", close, { once: true });
  document.body.append(ov);
  setTimeout(close, 4800);
}

/* ---------- LEAGUE (managers) ---------- */
function renderLeague() {
  const box = $("league-grid"); box.replaceChildren();
  const rows = Object.keys(STATE.teams).map(Number).map((id) => {
    let tot = 0, wins = 0, best = 0;
    for (const d of STATE.days) {
      const t = d.teams.find((x) => x.id === id); if (!t) continue;
      tot += t.total; best = Math.max(best, t.total);
      const top = d.teams.reduce((a, b) => (b.total > a.total ? b : a));
      if (top.id === id && top.total > 0) wins++;
    }
    // Prefer Yahoo's official season total (includes late stat corrections) when the collector provides it.
    const off = (STATE.index.standings || []).find((x) => x.id === id);
    if (off && off.points != null) tot = off.points;
    return { id, tot, wins, best };
  }).sort((a, b) => b.tot - a.tot);
  rows.forEach((r, i) => {
    box.append(el("div", { class: "mgr" + (i === 0 ? " first" : "") },
      el("div", { class: "mgr-rank", text: i === 0 ? "👑" : String(i + 1) }),
      avatar(r.id, "mgr-ph") || el("div", { class: "av mgr-ph" }),
      el("div", { class: "mgr-name", text: managerName(r.id) || teamName(r.id) }),
      el("div", { class: "mgr-team", text: teamName(r.id) }),
      el("div", { class: "mgr-pts", text: fmt(r.tot) }),
      el("div", { class: "mgr-sub", text: `${r.wins} nightly wins · best night ${fmt(r.best)}` })));
  });
}

/* ---------- WEEK ---------- */
function renderWeek() {
  const ws = weeks(); const w = ws.find((x) => x.key === STATE.curWeek) || ws[ws.length - 1];
  if (!w) return;
  $("week-select").value = w.key;
  const tot = weekTotals(w);
  const dayWins = {}; let bestNight = null, bestPlayer = null;
  for (const d of w.days) {
    const r = [...d.teams].sort((a, b) => b.total - a.total);
    if (r[0] && r[0].total > 0) dayWins[r[0].id] = (dayWins[r[0].id] || 0) + 1;
    for (const t of d.teams) {
      if (!bestNight || t.total > bestNight.v) bestNight = { v: t.total, id: t.id, date: d.date };
      for (const p of t.players) if (p.fpts != null && (!bestPlayer || p.fpts > bestPlayer.fpts)) bestPlayer = { ...p, team: t.id, date: d.date };
    }
  }
  const mostWins = Object.entries(dayWins).sort((a, b) => b[1] - a[1])[0];
  const lead = tot[0];
  $("week-tiles").replaceChildren(
    tile("Week leader", fmt(lead.v), teamName(lead.id), tot[1] ? `${fmt(lead.v - tot[1].v)} ahead of 2nd` : "", true, lead.id),
    bestPlayer ? tile("Best game of the week", fmt(bestPlayer.fpts), bestPlayer.name, `${teamName(bestPlayer.team)} · ${dLong(bestPlayer.date)}`) : tile("Best game of the week", "—"),
    tile("Best team night", fmt(bestNight.v), teamName(bestNight.id), dLong(bestNight.date), false, bestNight.id),
    mostWins ? tile("Most nightly wins", mostWins[1], teamName(+mostWins[0]), `out of ${w.days.length} nights`) : tile("Nightly wins", "—")
  );
  barList($("week-bars"), tot.map((t) => ({ id: t.id, label: teamName(t.id), v: t.v })), {
    tip: (it) => w.days.map((d) => ({ label: dShort(d.date), value: fmt((d.teams.find((t) => t.id === it.id) || {}).total) })),
  });
  heatmap($("week-heat"), w, tot.map((t) => t.id));
  // all weeks table
  const tb = $("weeks-table"); tb.replaceChildren();
  tb.append(el("thead", {}, el("tr", {}, ["Week", "Dates", "Winner", "Pts", "Runner-up", "Pts"].map((h, i) => el("th", { class: i === 3 || i === 5 ? "num" : null, text: h })))));
  const body = el("tbody");
  for (const x of [...ws].reverse()) {
    const t = weekTotals(x);
    body.append(el("tr", {}, el("td", { text: x.num }), el("td", { text: `${dShort(x.days[0].date)}–${dShort(x.days[x.days.length - 1].date)}` }),
      el("td", { text: "🏆 " + teamName(t[0].id) }), el("td", { class: "num big", text: fmt(t[0].v) }),
      el("td", { text: t[1] ? teamName(t[1].id) : "" }), el("td", { class: "num", text: t[1] ? fmt(t[1].v) : "" })));
  }
  tb.append(body);
}
function seqColor(v, max) {
  // sequential single-hue blue ramp, light -> dark (dark mode inverted to brighter = more)
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  const lightRamp = ["#e3effd", "#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
  const darkRamp = ["#172235", "#0e3d7e", "#0f4a96", "#1757ac", "#2370cd", "#257de0", "#519ced", "#84b9f3"];
  const ramp = dark ? darkRamp : lightRamp;
  if (!v || v <= 0) return dark ? "#1e2430" : "#f1f3f7";
  return ramp[Math.min(ramp.length - 1, Math.floor((v / max) * (ramp.length - 0.001)))];
}
function heatmap(container, w, order) {
  container.replaceChildren();
  const labW = 150, cw = 52, ch = 30, top = 24;
  const W = labW + cw * w.days.length, H = top + ch * order.length;
  const s = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Daily points by team", style: `max-width:${W}px` });
  let max = 1; const winners = {};
  for (const d of w.days) { const r = [...d.teams].sort((a, b) => b.total - a.total); winners[d.date] = r[0] && r[0].total > 0 ? r[0].id : null; for (const t of d.teams) max = Math.max(max, t.total); }
  w.days.forEach((d, j) => s.append(sv("text", { x: labW + j * cw + cw / 2, y: 14, "text-anchor": "middle", class: "heat-day" }, `${HEB_DAYS[parseD(d.date).getUTCDay()]} ${dShort(d.date)}`)));
  order.forEach((id, i) => {
    const y = top + i * ch;
    s.append(sv("text", { x: 0, y: y + ch / 2 + 4, "text-anchor": "start", class: "heat-lab" }, teamName(id).slice(0, 20)));
    w.days.forEach((d, j) => {
      const t = d.teams.find((x) => x.id === id); const v = t ? t.total : 0;
      const x = labW + j * cw;
      const r = sv("rect", { x: x + 1, y: y + 1, width: cw - 2, height: ch - 2, rx: 4, fill: seqColor(v, max), class: "cell", tabindex: 0 });
      const show = (e) => showTip(e, `${teamName(id)} · ${dLong(d.date)}`, [{ label: "Points", value: fmt(v) }]);
      r.addEventListener("pointermove", show); r.addEventListener("pointerleave", hideTip);
      r.addEventListener("focus", (e) => { const b = r.getBoundingClientRect(); show({ clientX: b.right, clientY: b.bottom }); }); r.addEventListener("blur", hideTip);
      s.append(r);
      if (winners[d.date] === id) s.append(sv("text", { x: x + cw / 2, y: y + ch / 2 + 4, "text-anchor": "middle", class: "star" }, "★"));
    });
  });
  container.append(s);
}

/* ---------- RECORDS ---------- */
function renderRecords() {
  const perfs = allPerformances();
  const nights = STATE.days.flatMap((d) => d.teams.map((t) => ({ ...t, date: d.date })));
  const gameDays = new Set(STATE.days.filter((d) => d.teams.some((t) => t.players.some((p) => p.played))).map((d) => d.date));
  const playedNights = nights.filter((n) => gameDays.has(n.date));
  const recs = [], shame = [];
  const bestP = [...perfs].sort((a, b) => b.fpts - a.fpts)[0];
  if (bestP) recs.push(["🔥", "Best single-player game", fmt(bestP.fpts), bestP.name, `${teamName(bestP.team)} · ${dLong(bestP.date)} · ${statLine(bestP.stats)}`, bestP.team]);
  const bestN = [...nights].sort((a, b) => b.total - a.total)[0];
  if (bestN) recs.push(["🚀", "Most team points in one night", fmt(bestN.total), bestN.name, dLong(bestN.date), bestN.id]);
  const allW = weeks(); const ws = allW.filter((w, i) => w.days.length === 7 || i === allW.length - 1);
  let bestW = null; for (const w of ws) { const t = weekTotals(w)[0]; if (t && (!bestW || t.v > bestW.v)) bestW = { ...t, w }; }
  if (bestW) recs.push(["📅", "Biggest week", fmt(bestW.v), teamName(bestW.id), `Week ${bestW.w.num} · ${dShort(bestW.w.days[0].date)}–${dShort(bestW.w.days[bestW.w.days.length - 1].date)}`, bestW.id]);
  const benchN = [...nights].sort((a, b) => b.bench - a.bench)[0];
  if (benchN && benchN.bench > 0) shame.push(["🪑", "Most points left on the bench", fmt(benchN.bench), benchN.name, dLong(benchN.date), benchN.id]);
  // biggest margin of victory in a night
  let margin = null;
  for (const d of STATE.days) { const r = [...d.teams].sort((a, b) => b.total - a.total); if (r[1] && r[0].total > 0) { const m = r[0].total - r[1].total; if (!margin || m > margin.m) margin = { m, t: r[0], d: d.date, second: r[1] }; } }
  if (margin) recs.push(["💥", "Biggest nightly win", "+" + fmt(margin.m), margin.t.name, `${dLong(margin.d)} · over ${margin.second.name}`, margin.t.id]);
  // daily crown streak
  let streak = null, cur = null;
  for (const d of STATE.days) { const r = [...d.teams].sort((a, b) => b.total - a.total); if (!r[0] || r[0].total <= 0) continue; if (cur && cur.id === r[0].id) cur.n++; else cur = { id: r[0].id, n: 1, from: d.date }; cur.to = d.date; if (!streak || cur.n > streak.n) streak = { ...cur }; }
  if (streak && streak.n > 1) recs.push(["👑", "Longest nightly-win streak", streak.n, teamName(streak.id), `${dShort(streak.from)}–${dShort(streak.to)}`, streak.id]);
  const worstN = [...playedNights].sort((a, b) => a.total - b.total)[0];
  if (worstN) shame.push(["🧊", "Coldest night", fmt(worstN.total), worstN.name, dLong(worstN.date), worstN.id]);
  // player with most 40+ games
  const big = {}; for (const p of perfs) if (p.fpts >= 40) big[p.name] = (big[p.name] || 0) + 1;
  const bigTop = Object.entries(big).sort((a, b) => b[1] - a[1])[0];
  if (bigTop) recs.push(["⭐", "Most 40+ games", bigTop[1], bigTop[0], "games with 40+ fantasy points"]);
  const pa = playerAgg().filter((a) => a.gp > 0);
  const mvp = [...pa].sort((a, b) => b.total - a.total)[0];
  if (mvp) recs.push(["🐐", "Player of the season (total)", fmt(mvp.total), mvp.name, `${teamName(mvp.team)} · ${mvp.gp} games · ${fmt(mvp.avg)} avg`, mvp.team]);
  const minGp = Math.min(5, Math.max(1, Math.floor(STATE.days.length / 4)));
  const bestAvg = [...pa].filter((a) => a.gp >= minGp).sort((a, b) => b.avg - a.avg)[0];
  if (bestAvg) recs.push(["📈", "Highest average", fmt(bestAvg.avg), bestAvg.name, `${teamName(bestAvg.team)} · ${bestAvg.gp} games`, bestAvg.team]);
  const realPts = [...perfs].filter((p) => p.stats).sort((a, b) => b.stats.pts - a.stats.pts)[0];
  if (realPts) recs.push(["🏀", "Most real points in a game", realPts.stats.pts, realPts.name, `${teamName(realPts.team)} · ${dLong(realPts.date)}`, realPts.team]);
  const worstP = [...perfs].filter(isStarter).sort((a, b) => a.fpts - b.fpts)[0];
  if (worstP) shame.push(["🫣", "Worst game (in the lineup)", fmt(worstP.fpts), worstP.name, `${teamName(worstP.team)} · ${dLong(worstP.date)}`, worstP.team]);

  // ---- Hall of shame extras ----
  let gap = null, lasts = {}, empties = {}, emptyN = null;
  for (const id of Object.keys(STATE.teams)) { lasts[id] = 0; empties[id] = 0; }
  for (const d of STATE.days) {
    const r = [...d.teams].sort((a, b) => b.total - a.total);
    if (r.length > 1 && r[0].total > 0) {
      const last = r[r.length - 1]; lasts[last.id] = (lasts[last.id] || 0) + 1;
      const g = r[0].total - last.total; if (!gap || g > gap.g) gap = { g, t: last, w: r[0], d: d.date };
    }
    if (!d.teams.some((t) => t.players.some((p) => p.played))) continue; // no games that night
    for (const t of d.teams) {
      const n = t.players.filter((p) => isStarter(p) && !p.played).length;
      empties[t.id] = (empties[t.id] || 0) + n;
      if (!emptyN || n > emptyN.n) emptyN = { n, t, d: d.date };
    }
  }
  if (gap) shame.push(["🐢", "Furthest behind the winner", "-" + fmt(gap.g), gap.t.name, `${dLong(gap.d)} · ${gap.w.name} won`, gap.t.id]);
  const lastTop = Object.entries(lasts).sort((a, b) => b[1] - a[1])[0];
  if (lastTop && lastTop[1] > 0) shame.push(["🥄", "Most last-place nights", lastTop[1], teamName(+lastTop[0]), `out of ${STATE.days.length} nights`, +lastTop[0]]);
  if (emptyN && emptyN.n > 0) shame.push(["🕳️", "Most empty lineup spots in a night", emptyN.n, emptyN.t.name, `${dLong(emptyN.d)} · starters who didn't play`, emptyN.t.id]);
  const fullWeeks = weeks().filter((w) => w.days.length === 7);
  let worstW = null; for (const w of fullWeeks) { const t = weekTotals(w); const l = t[t.length - 1]; if (l && (!worstW || l.v < worstW.v)) worstW = { ...l, w }; }
  if (worstW) shame.push(["📉", "Weakest week", fmt(worstW.v), teamName(worstW.id), `Week ${worstW.w.num}`, worstW.id]);
  const withStats = perfs.filter((p) => p.stats);
  const brick = [...withStats].sort((a, b) => (b.stats.fga - b.stats.fgm) - (a.stats.fga - a.stats.fgm))[0];
  if (brick) shame.push(["🧱", "Bricklayer (most missed shots)", brick.stats.fga - brick.stats.fgm, brick.name, `${brick.stats.fgm}/${brick.stats.fga} FG · ${teamName(brick.team)} · ${dLong(brick.date)}`, brick.team]);
  const tov = [...withStats].sort((a, b) => b.stats.to - a.stats.to)[0];
  if (tov && tov.stats.to > 0) shame.push(["🎁", "Most turnovers in a game", tov.stats.to, tov.name, `${teamName(tov.team)} · ${dLong(tov.date)}`, tov.team]);
  const card = ([ic, k, v, w, s, tid]) => el("div", { class: "rec" }, el("div", { class: "rec-top" }, el("span", { class: "ic", text: ic }), tid != null ? avatar(tid, "rec-ph") : null), el("div", { class: "k", text: k }), el("div", { class: "v", text: v }), el("div", { class: "w", text: w }), el("div", { class: "s", text: s }));
  $("records-grid").replaceChildren(...recs.map(card));
  $("shame-grid").replaceChildren(...shame.map(card));
  barList($("last-bars"), Object.entries(lasts).map(([id, v]) => ({ id: +id, label: teamName(+id), v })).sort((a, b) => b.v - a.v), { valFmt: (v) => `${v} 🥄` });
  barList($("empty-bars"), Object.entries(empties).map(([id, v]) => ({ id: +id, label: teamName(+id), v })).sort((a, b) => b.v - a.v), { valFmt: (v) => String(v) });
  const wkWins = {}; for (const id of Object.keys(STATE.teams)) wkWins[id] = 0;
  for (const w of ws) { const t = weekTotals(w)[0]; if (t && t.v > 0) wkWins[t.id]++; }
  barList($("weekwins-bars"), Object.entries(wkWins).map(([id, v]) => ({ id: +id, label: teamName(+id), v })).sort((a, b) => b.v - a.v), { valFmt: (v) => `${v} 🏆` });

  const crowns = {}; const bench = {};
  for (const id of Object.keys(STATE.teams)) { crowns[id] = 0; bench[id] = 0; }
  for (const d of STATE.days) { const r = [...d.teams].sort((a, b) => b.total - a.total); if (r[0] && r[0].total > 0) crowns[r[0].id]++; for (const t of d.teams) bench[t.id] = (bench[t.id] || 0) + t.bench; }
  barList($("crowns-bars"), Object.entries(crowns).map(([id, v]) => ({ id: +id, label: teamName(+id), v })).sort((a, b) => b.v - a.v), { valFmt: (v) => `${v} 👑` });
  barList($("bench-bars"), Object.entries(bench).map(([id, v]) => ({ id: +id, label: teamName(+id), v })).sort((a, b) => b.v - a.v));
}

/* ---------- TRENDS ---------- */
function renderTrends() {
  const box = $("cum-chart"); box.replaceChildren();
  const ids = Object.keys(STATE.teams).map(Number);
  const dates = STATE.days.map((d) => d.date);
  if (dates.length < 2) { box.append(el("div", { class: "empty", text: "The chart appears after two days of data" })); renderForm(); return; }
  const cum = {}; for (const id of ids) { let s = 0; cum[id] = STATE.days.map((d) => { const t = d.teams.find((x) => x.id === id); s += t ? t.total : 0; return s; }); }
  const W = 1000, H = 420, L = 56, R = 210, T = 14, B = 30;
  const max = Math.max(...ids.map((id) => cum[id][cum[id].length - 1])) * 1.05 || 1;
    const x = (i) => L + (i / (dates.length - 1)) * (W - L - R), y = (v) => T + (1 - v / max) * (H - T - B);
  const s = sv("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Cumulative points over the season", direction: "ltr" });
  const ax = sv("g", { class: "ax" });
  const step = Math.pow(10, Math.floor(Math.log10(max / 4))); const nice = [1, 2, 2.5, 5, 10].map((m) => m * step).find((v) => max / v <= 6);
  for (let v = 0; v <= max; v += nice) { ax.append(sv("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: v === 0 ? "baseline" : "gridline" })); ax.append(sv("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, v >= 1000 ? (v / 1000).toFixed(v % 1000 ? 1 : 0) + "K" : v)); }
  const every = Math.ceil(dates.length / 8);
  dates.forEach((d, i) => { if (i % every === 0 || i === dates.length - 1) ax.append(sv("text", { x: x(i), y: H - 8, "text-anchor": "middle" }, dShort(d))); });
  s.append(ax);
  const final = ids.map((id) => ({ id, v: cum[id][cum[id].length - 1] })).sort((a, b) => b.v - a.v);
  const leader = final[0].id; const sel = STATE.focus; const focus = sel ?? leader;
  const drawOrder = [...ids].sort((a, b) => (a === focus) - (b === focus) || (a === leader) - (b === leader));
  for (const id of drawOrder) {
    const dpath = cum[id].map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    s.append(sv("path", { d: dpath, class: "line" + (id === focus ? " hi" : "") + (sel != null && id !== sel ? " dim" : ""), style: `stroke:${teamColor(id)}` }));
  }
  // end labels, de-collided
  const labs = final.map((f) => ({ ...f, y: y(f.v) + 4 }));
  for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 14) labs[i].y = labs[i - 1].y + 14;
  for (const l of labs) {
    s.append(sv("line", { x1: W - R + 6, x2: W - R + 18, y1: l.y - 4, y2: l.y - 4, style: `stroke:${teamColor(l.id)}`, "stroke-width": l.id === focus ? 4 : 2.5, "stroke-linecap": "round", opacity: sel != null && l.id !== sel ? 0.3 : 1 }));
    s.append(sv("text", { x: W - R + 23, y: l.y, class: "endlab" + (l.id === focus ? "" : " mute") }, `${teamName(l.id).slice(0, 22)} ${fmt(l.v)}`));
  }
  // crosshair hover
  const cross = sv("line", { class: "cross", y1: T, y2: H - B, visibility: "hidden" }); s.append(cross);
  const dot = sv("circle", { r: 5, fill: teamColor(focus), stroke: "var(--surface)", "stroke-width": 2, visibility: "hidden" }); s.append(dot);
  const hit = sv("rect", { x: L, y: T, width: W - L - R, height: H - T - B, fill: "transparent" }); s.append(hit);
  hit.addEventListener("pointermove", (e) => {
    const pt = s.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; const p = pt.matrixTransform(s.getScreenCTM().inverse());
    const i = Math.max(0, Math.min(dates.length - 1, Math.round(((p.x - L) / (W - L - R)) * (dates.length - 1))));
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(cum[focus][i])); dot.setAttribute("visibility", "visible");
    const rows = ids.map((id) => ({ id, v: cum[id][i] })).sort((a, b) => b.v - a.v).map((r) => ({ label: teamName(r.id), value: fmt(r.v), color: teamColor(r.id) }));
    showTip(e, dLong(dates[i]), rows);
  });
  hit.addEventListener("pointerleave", () => { hideTip(); cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); });
  box.append(s);
  renderForm();
}
function renderForm() {
  const box = $("form-table"); box.replaceChildren();
  const last7 = STATE.days.slice(-7);
  const rows = Object.keys(STATE.teams).map(Number).map((id) => {
    const all = STATE.days.map((d) => (d.teams.find((t) => t.id === id) || {}).total || 0);
    const l7 = last7.map((d) => (d.teams.find((t) => t.id === id) || {}).total || 0);
    const avg = all.reduce((a, b) => a + b, 0) / (all.length || 1), avg7 = l7.reduce((a, b) => a + b, 0) / (l7.length || 1);
    return { id, avg, avg7, tot: all.reduce((a, b) => a + b, 0), diff: avg7 - avg };
  }).sort((a, b) => b.avg7 - a.avg7);
  const tb = el("table", { class: "tbl" });
  tb.append(el("thead", {}, el("tr", {}, ["Team", "Last 7 days avg", "Season avg", "Trend", "Total tracked"].map((h, i) => el("th", { class: i ? "num" : null, text: h })))));
  const body = el("tbody");
  for (const r of rows) body.append(el("tr", {}, el("td", { text: teamName(r.id) }), el("td", { class: "num big", text: fmt(r.avg7) }), el("td", { class: "num", text: fmt(r.avg) }),
    el("td", { class: "num " + (r.diff >= 0 ? "up" : "down"), text: (r.diff >= 0 ? "▲ " : "▼ ") + fmt(Math.abs(r.diff)) }), el("td", { class: "num", text: fmt(r.tot) })));
  tb.append(body); box.append(tb);
}

/* ---------- PLAYERS ---------- */
function playerAgg() {
  const m = new Map();
  for (const d of STATE.days) for (const t of d.teams) for (const p of t.players) {
    const k = p.name + "|" + (p.nba || "");
    if (!m.has(k)) m.set(k, { name: p.name, nba: p.nba, pos: p.pos, team: t.id, gp: 0, total: 0, started: 0, best: null, bestDate: null, last: null });
    const a = m.get(k); a.team = t.id; a.pos = p.pos || a.pos;
    if (p.fpts != null && p.played !== false) {
      a.gp++; a.total += p.fpts; if (isStarter(p)) a.started += p.fpts;
      if (a.best == null || p.fpts > a.best) { a.best = p.fpts; a.bestDate = d.date; }
      a.last = p.fpts;
    }
  }
  return [...m.values()].map((a) => ({ ...a, avg: a.gp ? a.total / a.gp : 0 }));
}
function renderPlayers() {
  const q = $("player-search").value.trim().toLowerCase();
  let rows = playerAgg().filter((r) => r.gp > 0 && (!q || r.name.toLowerCase().includes(q) || teamName(r.team).toLowerCase().includes(q)));
  const k = STATE.sortKey; rows.sort((a, b) => (b[k] ?? -1) - (a[k] ?? -1));
  const cols = [["#", null], ["Player", null], ["Fantasy team", null], ["NBA", null], ["GP", "gp"], ["Total", "total"], ["Avg", "avg"], ["Counted (started)", "started"], ["Best", "best"], ["Last", "last"]];
  const tb = $("players-table"); tb.replaceChildren();
  tb.append(el("thead", {}, el("tr", {}, cols.map(([h, key], i) => el("th", { class: [i >= 4 ? "num" : "", key === k ? "on" : ""].join(" ").trim() || null, text: h, onclick: key ? () => { STATE.sortKey = key; renderPlayers(); } : null })))));
  const body = el("tbody");
  rows.slice(0, STATE.shown).forEach((r, i) => body.append(el("tr", {},
    el("td", { class: "num", text: i + 1 }), el("td", { text: r.name }), el("td", { text: teamName(r.team) }), el("td", { text: r.nba || "" }),
    el("td", { class: "num", text: r.gp }), el("td", { class: "num big", text: fmt(r.total) }), el("td", { class: "num", text: fmt(r.avg) }),
    el("td", { class: "num", text: fmt(r.started) }), el("td", { class: "num", text: fmt(r.best), title: r.bestDate ? dLong(r.bestDate) : null }), el("td", { class: "num", text: fmt(r.last) }))));
  tb.append(body);
  $("players-more").hidden = rows.length <= STATE.shown;
}

/* ---------- boot ---------- */
function fillSelects() {
  const ds = $("day-select"); ds.replaceChildren(...[...STATE.days].reverse().map((d) => el("option", { value: d.date, text: dLong(d.date) })));
  const ws = $("week-select"); ws.replaceChildren(...weeks().reverse().map((w) => el("option", { value: w.key, text: `Week ${w.num} · ${dShort(w.days[0].date)}–${dShort(w.days[w.days.length - 1].date)}` })));
  const fs = $("focus-select"); fs.replaceChildren(el("option", { value: "", text: "All teams (leader bold)" }), ...Object.values(STATE.teams).map((t) => el("option", { value: t.id, text: `Highlight: ${t.name}` })));
}
function bind() {
  const dates = () => STATE.days.map((x) => x.date);
  $("prev-day").onclick = () => { const d = dates(); const i = d.indexOf(STATE.curDay); if (i > 0) { STATE.curDay = d[i - 1]; renderNight(); } };
  $("next-day").onclick = () => { const d = dates(); const i = d.indexOf(STATE.curDay); if (i < d.length - 1) { STATE.curDay = d[i + 1]; renderNight(); } };
  $("day-select").onchange = (e) => { STATE.curDay = e.target.value; renderNight(); };
  $("week-select").onchange = (e) => { STATE.curWeek = e.target.value; renderWeek(); };
  $("focus-select").onchange = (e) => { STATE.focus = e.target.value ? +e.target.value : null; renderTrends(); };
  $("roster-close").onclick = () => { $("roster-card").hidden = true; };
  $("player-search").oninput = () => { STATE.shown = 40; renderPlayers(); };
  $("players-more").onclick = () => { STATE.shown += 60; renderPlayers(); };
  let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(renderTrends, 200); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", renderWeek);
}
(async function main() {
  try { await load(); } catch (e) { $("updated").textContent = "Could not load data"; console.error(e); return; }
  const idx = STATE.index;
  $("season").textContent = idx.league.season || "";
  $("scoring").textContent = idx.league.scoring ? `Scoring: ${idx.league.scoring}` : "";
  $("demo-banner").hidden = !idx.league.demo;
  if (idx.updated) { const u = new Date(idx.updated); $("updated").textContent = "Updated " + u.toLocaleString("en-US", { timeZone: "Asia/Jerusalem", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) + " (Israel)"; }
  if (!STATE.days.length) { $("updated").textContent = "No data yet. The first update runs at 08:00 Israel time."; return; }
  STATE.curDay = STATE.days[STATE.days.length - 1].date;
  STATE.curWeek = weekKey(STATE.curDay);
  fillSelects(); bind();
  showIntro();
  renderNight(); renderLeague(); renderWeek(); renderRecords(); renderTrends(); renderPlayers();
})();
