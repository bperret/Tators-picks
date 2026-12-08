// Bowl Pick 'em (item 3, real contest from Dec 8, 2026; Benton: "check multiple sources for the bowls and let's open it up").
// Each picker chooses up to 10 of the 36 non-CFP bowls (the Celebration Bowl is left out) and picks them against the spread.
// One 3 point field goal on a picked bowl. Blank picks score 0. Tiebreaker: total points in one fixed bowl, picked or not
// (blank = 0). Winner only, 5% from 2027. The Computer plays unranked and cannot win; its picks stay hidden until the lock.
// Entries save in bowl_picks as {sel: {bowlId: "a" | "h"}, lock: bowlId, tb}. The server clock enforces the lock (423).
// Before the lock a picker sees only their own sheet and the entry count; every sheet shows after it.
// Lines are set once before picks open and do not move after the lock. Results come from ESPN after each bowl (the "bowls"
// job), or the commissioner enters them (admin action "bowls"). A hand-entered result is never overwritten.
// Settings live in kv "bowls" ({season, lock, lines: {id: line}, totals: {id: total}, res: {id: {a, h} | {void: true}},
// tbId, bot, champs: {season: [ids]}, off}).
import { q, getKv, setKv } from "./db.js";
import { canon } from "./teams.js";

export const BW_SEASON = 2026;
// Tue Dec 15, 4:15 PM CT: 15 minutes before the Salute to Veterans Bowl (5:30 PM ET on ESPN). Agreed by Benton Dec 6.
export const BW_LOCK = "2026-12-15T22:15:00Z";
export const BW_PICKS = 10;
export const BW_TB_MAX = 200;
// The field, announced Sun Dec 6: matchups and kickoffs from ESPN's 2026-27 schedule, matched against Bleacher Report's
// and fbschedules' lists (checked Dec 8). Team a is listed first, team h second. line is team h's spread (negative = h
// favored): FanDuel via CBS Sports, Dec 7, favorites checked against Covers' win odds and two other books. Half-point rule:
// the Alamo Bowl's Oregon -4 becomes -4.5 (the underdog gets the half). total is the over/under from the same list.
export const BW_GAMES = [
  ["b01", "Salute to Veterans Bowl", "2026-12-15T22:30:00Z", "Montgomery, Ala.", "Kennesaw State", "Tulsa", -7.5, 55.5],
  ["b02", "Frisco Football Classic", "2026-12-16T02:00:00Z", "Frisco, Texas", "Buffalo", "North Texas", -10.5, 58.5],
  ["b03", "San Juan Bowl", "2026-12-17T00:30:00Z", "San Juan, P.R.", "South Alabama", "Fresno State", -6.5, 55.5],
  ["b04", "Boca Raton Bowl", "2026-12-18T16:00:00Z", "Boca Raton, Fla.", "Florida Atlantic", "UConn", -3.5, 65.5],
  ["b05", "Gasparilla Bowl", "2026-12-18T19:30:00Z", "Tampa, Fla.", "Cincinnati", "Alabama", -13.5, 54.5],
  ["b06", "Myrtle Beach Bowl", "2026-12-21T16:00:00Z", "Conway, S.C.", "Middle Tennessee", "App State", -3.5, 52.5],
  ["b07", "Famous Idaho Potato Bowl", "2026-12-21T19:30:00Z", "Boise, Idaho", "Western Michigan", "Texas State", -7.5, 55.5],
  ["b08", "Puerto Rico Bowl", "2026-12-22T18:30:00Z", "Bayamón, P.R.", "Delaware", "Miami (OH)", -2.5, 55.5],
  ["b09", "Cure Bowl", "2026-12-22T22:00:00Z", "Orlando, Fla.", "Toledo", "Georgia Southern", -6.5, 51.5],
  ["b10", "Independence Bowl", "2026-12-23T01:30:00Z", "Shreveport, La.", "Arizona State", "Washington", -3.5, 50.5],
  ["b11", "New Orleans Bowl", "2026-12-23T19:00:00Z", "New Orleans", "Louisiana", "Jacksonville State", -1.5, 51.5],
  ["b12", "Armed Forces Bowl", "2026-12-23T22:30:00Z", "Fort Worth, Texas", "UTSA", "Air Force", -6.5, 53.5],
  ["b13", "Poinsettia Bowl", "2026-12-24T00:30:00Z", "San Diego", "Stanford", "Oregon State", -1.5, 65.5],
  ["b14", "Frisco Bowl", "2026-12-24T02:00:00Z", "Frisco, Texas", "New Mexico", "Liberty", -2.5, 41.5],
  ["b15", "New Mexico Bowl", "2026-12-24T19:30:00Z", "Albuquerque, N.M.", "Tulane", "Wyoming", -3.5, 45.5],
  ["b16", "Hawai'i Bowl", "2026-12-25T00:00:00Z", "Honolulu", "San Diego State", "UNLV", -2.5, 52.5],
  ["b17", "Pinstripe Bowl", "2026-12-26T17:00:00Z", "New York", "Northwestern", "Virginia", -1.5, 42.5],
  ["b18", "Fenway Bowl", "2026-12-26T19:00:00Z", "Boston", "Pittsburgh", "James Madison", -2.5, 54.5],
  ["b19", "Duke's Mayo Bowl", "2026-12-26T20:30:00Z", "Charlotte, N.C.", "Illinois", "North Carolina", -4.5, 48.5],
  ["b20", "68 Ventures Bowl", "2026-12-26T22:30:00Z", "Mobile, Ala.", "Central Michigan", "Marshall", -2.5, 50.5],
  ["b21", "Cactus Bowl", "2026-12-27T00:30:00Z", "Tempe, Ariz.", "Minnesota", "UCF", -3.5, 41.5],
  ["b22", "Military Bowl", "2026-12-28T19:00:00Z", "Annapolis, Md.", "Army", "Virginia Tech", -3.5, 50.5],
  ["b23", "Holiday Bowl", "2026-12-28T22:00:00Z", "San Diego", "Duke", "Arizona", -5.5, 51.5],
  ["b24", "Birmingham Bowl", "2026-12-29T19:00:00Z", "Birmingham, Ala.", "East Carolina", "South Carolina", -12.5, 45.5],
  ["b25", "Pop-Tarts Bowl", "2026-12-29T22:30:00Z", "Orlando, Fla.", "Oklahoma State", "Clemson", -2.5, 50.5],
  ["b26", "Alamo Bowl", "2026-12-30T02:00:00Z", "San Antonio", "Houston", "Oregon", -4.5, 55.5],
  ["b27", "Gator Bowl", "2026-12-30T16:30:00Z", "Jacksonville, Fla.", "Louisville", "Auburn", -1.5, 55.5],
  ["b28", "Music City Bowl", "2026-12-30T20:00:00Z", "Nashville, Tenn.", "Penn State", "Kentucky", -3.5, 46.5],
  ["b29", "ReliaQuest Bowl", "2026-12-31T17:00:00Z", "Tampa, Fla.", "Nebraska", "Florida", -2.5, 47.5],
  ["b30", "Sun Bowl", "2026-12-31T19:00:00Z", "El Paso, Texas", "SMU", "UCLA", -4.5, 48.5],
  ["b31", "Las Vegas Bowl", "2026-12-31T20:45:00Z", "Las Vegas", "Ole Miss", "USC", -1.5, 57.5],
  ["b32", "Texas Bowl", "2027-01-01T00:30:00Z", "Houston", "Baylor", "Missouri", -7.5, 47.5],
  ["b33", "Citrus Bowl", "2027-01-02T17:00:00Z", "Orlando, Fla.", "Wisconsin", "Oklahoma", -6.5, 37.5],
  ["b34", "First Responder Bowl", "2027-01-02T20:30:00Z", "Dallas", "Memphis", "Louisiana Tech", -2.5, 58.5],
  ["b35", "Arizona Bowl", "2027-01-02T21:30:00Z", "Tucson, Ariz.", "Ohio", "North Dakota State", -9.5, 44.5],
  ["b36", "Liberty Bowl", "2027-01-03T00:30:00Z", "Memphis, Tenn.", "Iowa State", "LSU", -6.5, 52.5],
].map(([id, name, kick, site, a, h, line, total]) => ({ id, name, kick, site, a, h, line, total }));
const BY_ID = Object.fromEntries(BW_GAMES.map((g) => [g.id, g]));

// The half-point rule: a whole number gives the underdog the half.
export function bwHalf(v) {
  if (Math.abs(v % 1) === 0.5) return v;
  const r = Math.round(v * 2) / 2;
  if (Math.abs(r % 1) === 0.5) return r;
  return r < 0 ? r - 0.5 : r > 0 ? r + 0.5 : 0.5;
}

export async function bowlCfg() {
  const c = (await getKv("bowls", null)) || {};
  const lines = c.lines || {}, totals = c.totals || {};
  const games = BW_GAMES.map((g) => ({ ...g, line: Number.isFinite(lines[g.id]) ? lines[g.id] : g.line, total: Number.isFinite(totals[g.id]) ? totals[g.id] : g.total }));
  return { ...c, season: c.season || BW_SEASON, lock: c.lock || BW_LOCK, games };
}

// Tiebreaker bowl: the AP ranks of its two teams added (unranked = 26), then the best single rank, then the earlier kickoff.
export function bwTieId(games, apRank) {
  const r = (t) => Math.min(apRank[canon(t)] || 26, 26);
  return [...games].sort((x, y) => (r(x.a) + r(x.h)) - (r(y.a) + r(y.h)) || Math.min(r(x.a), r(x.h)) - Math.min(r(y.a), r(y.h)) || Date.parse(x.kick) - Date.parse(y.kick))[0].id;
}
function apRanks(rk) {
  const m = {};
  for (const t of (rk && rk.ap && rk.ap.teams) || []) if (t && t.team && t.rank) m[canon(t.team)] = t.rank;
  return m;
}

// The Computer: the average projected margin of FPI, SP+, and VSiN (rating gaps, neutral site) against each line.
// It takes its 10 biggest edges. Field goal: the biggest edge where every rating agrees, else the biggest. Tiebreaker: the total.
export function bwBot(games, rk, tbId) {
  const rate = (k) => { const m = {}; for (const t of (rk && rk.power && rk.power[k] && rk.power[k].teams) || []) if (Number.isFinite(t.rating)) m[canon(t.team)] = t.rating; return m; };
  const M = ["fpi", "sp", "vsin"].map(rate);
  const ev = games.map((g) => {
    const gaps = M.filter((m) => canon(g.a) in m && canon(g.h) in m).map((m) => m[canon(g.h)] - m[canon(g.a)]);
    if (!gaps.length) return null;
    const proj = gaps.reduce((x, y) => x + y, 0) / gaps.length; // team h's margin
    const edge = proj + g.line; // positive: h covers
    const side = edge > 0 ? "h" : "a";
    const agree = gaps.every((x) => (x + g.line > 0) === (edge > 0));
    return { id: g.id, side, edge: Math.abs(edge), agree };
  }).filter(Boolean).sort((x, y) => y.edge - x.edge).slice(0, BW_PICKS);
  const sel = Object.fromEntries(ev.map((e) => [e.id, e.side]));
  const fg = (ev.find((e) => e.agree) || ev[0] || {}).id || null;
  const tg = games.find((g) => g.id === tbId);
  return { sel, lock: fg, tb: tg ? Math.round(tg.total) : 0 };
}

// A sheet: up to 10 bowls, each "a" or "h"; the field goal on one of them; a tiebreaker 0 to 200.
export function cleanBowls(raw) {
  const sel = {};
  for (const [id, v] of Object.entries((raw && raw.sel) || {})) {
    if (v == null || v === "") continue;
    if (!BY_ID[id]) throw new Error("That bowl is not in the contest.");
    if (v !== "a" && v !== "h") throw new Error("Pick one of the two teams.");
    sel[id] = v;
  }
  if (Object.keys(sel).length > BW_PICKS) throw new Error(`Pick ${BW_PICKS} bowls at most.`);
  const out = { sel };
  const lk = raw && raw.lock;
  if (lk) {
    if (!sel[lk]) throw new Error("Your field goal must be on a bowl you picked.");
    out.lock = lk;
  }
  const tb = raw && raw.tb;
  if (tb != null && tb !== "") {
    const n = Number(tb);
    if (!Number.isInteger(n) || n < 0 || n > BW_TB_MAX) throw new Error(`The tiebreaker must be a whole number from 0 to ${BW_TB_MAX}.`);
    out.tb = n;
  }
  return out;
}

export async function saveBowls(me, raw, now = Date.now()) {
  const cfg = await bowlCfg();
  if (cfg.off) return { status: 404, error: "Bowl Pick 'em is not open." };
  if (now >= Date.parse(cfg.lock)) return { status: 423, error: "Bowl Pick 'em locked. The site refused this save." };
  let data;
  try { data = cleanBowls(raw); } catch (e) { return { status: 400, error: e.message }; }
  await q(
    `insert into bowl_picks (player_id, season, data, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (player_id, season) do update set data = excluded.data, updated_at = now()`,
    [me.id, cfg.season, JSON.stringify(data)]
  );
  return { status: 200, data };
}

// Which side covered. Lines are half points, so there is no push.
export function bwCover(g, r) {
  if (!r || r.void || !Number.isFinite(r.a) || !Number.isFinite(r.h)) return null;
  return r.h - r.a + g.line > 0 ? "h" : "a";
}
// Points and record for one sheet: 1 a right pick, 3 for the field goal. Same math as the page.
export function bowlScore(data, games, res) {
  let pts = 0, w = 0, l = 0;
  for (const g of games) {
    const sd = data && data.sel && data.sel[g.id];
    const c = sd && bwCover(g, res[g.id]);
    if (!c) continue;
    if (c === sd) { w++; pts += data.lock === g.id ? 3 : 1; } else l++;
  }
  return { pts, w, l };
}
const decided = (r) => !!r && (r.void || (Number.isFinite(r.a) && Number.isFinite(r.h)));

// Champions once every bowl is final or void: most points, then the smaller tiebreaker miss. Ties share.
export function bowlChampions(cfg, rows, activeIds) {
  const res = cfg.res || {};
  if (!cfg.games.every((g) => decided(res[g.id]))) return null;
  const tr = res[cfg.tbId];
  const tbTotal = tr && !tr.void ? tr.a + tr.h : null;
  const P = rows.filter((r) => activeIds.has(r.player_id) && Object.keys((r.data && r.data.sel) || {}).length);
  if (!P.length) return [];
  const sc = P.map((r) => ({ id: r.player_id, pts: bowlScore(r.data, cfg.games, res).pts, miss: tbTotal == null ? 0 : Math.abs((Number.isInteger(r.data.tb) ? r.data.tb : 0) - tbTotal) }));
  const top = Math.max(...sc.map((x) => x.pts));
  const best = Math.min(...sc.filter((x) => x.pts === top).map((x) => x.miss));
  return sc.filter((x) => x.pts === top && x.miss === best).map((x) => x.id).sort();
}

export async function saveBowlChamps(cfg) {
  const rows = await q("select player_id, data from bowl_picks where season = $1", [cfg.season]);
  const active = new Set((await q("select id from players where not coalesce(removed, false)")).map((r) => r.id));
  const ch = bowlChampions(cfg, rows, active);
  cfg.champs = cfg.champs || {};
  if (ch) cfg.champs[cfg.season] = ch; else delete cfg.champs[cfg.season];
  return ch;
}

// The tiebreaker bowl and the Computer's sheet are fixed the first time anyone loads the contest after the lock, so a later
// poll or ratings update cannot move them. Before that, the tiebreaker follows today's AP poll.
async function settle(cfg, open) {
  const rk = await getKv("rankings", null);
  const kv = (await getKv("bowls", null)) || {};
  if (!cfg.tbId) cfg.tbId = bwTieId(cfg.games, apRanks(rk));
  if (open) return cfg;
  if (!kv.tbId || !kv.bot) {
    kv.tbId = kv.tbId || cfg.tbId;
    kv.bot = kv.bot || bwBot(cfg.games, rk, kv.tbId);
    await setKv("bowls", kv);
    cfg.tbId = kv.tbId; cfg.bot = kv.bot;
  }
  return cfg;
}

// What a login sees. kv bowls.off hides the contest (the test server starts with it off).
export async function bowlView(me, players, now = Date.now()) {
  let cfg = await bowlCfg();
  if (cfg.off) return null;
  const open = now < Date.parse(cfg.lock);
  cfg = await settle(cfg, open);
  const rows = await q("select player_id, data from bowl_picks where season = $1", [cfg.season]);
  const active = new Set(players.filter((p) => !p.removed).map((p) => p.id));
  const has = (r) => Object.keys((r.data && r.data.sel) || {}).length;
  const live = rows.filter((r) => active.has(r.player_id) && has(r));
  const mineRow = rows.find((r) => r.player_id === me.id);
  const v = { season: cfg.season, lock: cfg.lock, open, picks: BW_PICKS, tbMax: BW_TB_MAX, games: cfg.games, tbId: cfg.tbId, mine: (mineRow && mineRow.data) || { sel: {} }, n: live.length, res: cfg.res || {}, champs: cfg.champs || {} };
  if (me.is_commish) v.entered = Object.fromEntries(live.map((r) => [r.player_id, { n: has(r), fg: !!r.data.lock, tb: Number.isInteger(r.data.tb) }]));
  if (!open) { v.sheets = Object.fromEntries(live.map((r) => [r.player_id, r.data])); v.bot = cfg.bot || null; }
  return v;
}

// ---------- results from ESPN ----------
// Bowls that kicked off at least 3.5 hours ago, within the last 4 days, with no result yet, grouped by Eastern date
// (ESPN's scoreboard date). One scoreboard call per date. Hand-entered results are never touched.
export function bowlsDue(cfg, now) {
  const res = cfg.res || {};
  const days = {};
  for (const g of cfg.games) {
    const k = Date.parse(g.kick);
    if (decided(res[g.id]) || now < k + 3.5 * 3600e3 || now > k + 4 * 864e5) continue;
    const d = new Date(k).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).replace(/-/g, "");
    (days[d] = days[d] || []).push(g);
  }
  return days;
}

export async function bowlScoresJob(scoreboardForDate, now = Date.now()) {
  const cfg = await bowlCfg();
  if (cfg.off) return { idle: true, msg: "Bowl Pick 'em is off." };
  const days = bowlsDue(cfg, now);
  const keys = Object.keys(days);
  if (!keys.length) return { idle: true, msg: "No bowl is waiting on a final." };
  const kv = (await getKv("bowls", null)) || {};
  kv.res = { ...(kv.res || {}) };
  const got = [], missing = [], dead = [];
  for (const d of keys) {
    const sb = await scoreboardForDate(d);
    for (const g of days[d]) {
      const A = canon(g.a), H = canon(g.h);
      const ev = sb.games.find((x) => { const n = [canon(x.away.name), canon(x.home.name)]; return n.includes(A) && n.includes(H); });
      if (!ev) { missing.push(g.name); continue; }
      if (ev.dead) { dead.push(g.name); continue; }
      if (!ev.completed || ev.away.score == null || ev.home.score == null) continue;
      const sc = (t) => (canon(ev.away.name) === t ? ev.away.score : ev.home.score);
      kv.res[g.id] = { a: sc(A), h: sc(H), src: "espn" };
      got.push(`${g.name}: ${g.a} ${sc(A)}, ${g.h} ${sc(H)}`);
    }
  }
  if (got.length) {
    const c2 = { ...cfg, res: kv.res, champs: kv.champs, tbId: kv.tbId || cfg.tbId };
    await saveBowlChamps(c2);
    kv.champs = c2.champs;
    await setKv("bowls", kv);
  }
  const notes = [];
  if (missing.length) notes.push(`Not on ESPN's scoreboard yet: ${missing.join(", ")}. Enter the score on the Bowls tab if it stays missing.`);
  if (dead.length) notes.push(`Postponed or canceled: ${dead.join(", ")}. Void it on the Bowls tab.`);
  if (!got.length) return { idle: true, msg: ["No new bowl finals.", ...notes].join(" "), notes, got };
  return { msg: `Saved ${got.length} bowl final${got.length === 1 ? "" : "s"}: ${got.join("; ")}.${notes.length ? " " + notes.join(" ") : ""}`, notes, got };
}
