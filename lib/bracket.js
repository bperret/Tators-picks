// CFP bracket challenge (item 2, real contest from Dec 6, 2026; Benton: "open up playoffs for picks").
// One bracket per picker per season, fully filled out, one lock. Rounds score 1, 2, 4, 8 (perfect 28). A pick on a team
// that is already out scores 0, and nobody re-picks. Tiebreaker: total points in the title game (blank = 0).
// Picks save in bracket_picks as {picks: {gameId: seed}, tb}. The server clock enforces the lock (423 at or after it).
// Before the lock a picker sees only their own bracket and the entry count; every bracket shows after it.
// The commissioner enters each winner (by seed) and the title game total after the lock (admin action "bracket").
// Settings live in kv "bracket" ({season, field, lock, res: {gameId: seed}, tb, champs: {season: [ids]}}).
import { q, getKv } from "./db.js";

export const BK_SEASON = 2026;
// The 2026 field as the committee seeded it, Sun Dec 6 (Saturday Down South and NCAA.com, Dec 6). Seed n is index n - 1.
export const BK_FIELD = ["Georgia", "Utah", "Notre Dame", "Wake Forest", "Texas", "Tennessee", "Miami", "BYU", "Indiana", "Texas Tech", "Iowa", "Boise State"];
// Fri Dec 18, 6:45 PM CT: 15 minutes before the first game (No. 9 Indiana at No. 8 BYU, 8 PM ET). kv bracket.lock overrides it.
export const BK_LOCK = "2026-12-19T00:45:00Z";
// Same game ids and order as the page (BRK). a and b are seeds or the game whose winner comes in.
export const BK_GAMES = [
  { id: "f1", r: 0, a: 9, b: 8 }, { id: "f2", r: 0, a: 12, b: 5 }, { id: "f3", r: 0, a: 10, b: 7 }, { id: "f4", r: 0, a: 11, b: 6 },
  { id: "q1", r: 1, a: "f1", b: 1 }, { id: "q2", r: 1, a: 4, b: "f2" }, { id: "q3", r: 1, a: "f3", b: 2 }, { id: "q4", r: 1, a: 3, b: "f4" },
  { id: "s1", r: 2, a: "q1", b: "q2" }, { id: "s2", r: 2, a: "q3", b: "q4" }, { id: "t", r: 3, a: "s1", b: "s2" },
];
export const BK_PTS = [1, 2, 4, 8];
export const BK_TB_MAX = 200;
const side = (v, P) => (typeof v === "number" ? v : P[v] || null);
export const bkCount = (d) => Object.keys((d && d.picks) || {}).length;

export async function bracketCfg() {
  const c = (await getKv("bracket", null)) || {};
  return { ...c, season: c.season || BK_SEASON, field: Array.isArray(c.field) && c.field.length === 12 ? c.field : BK_FIELD, lock: c.lock || BK_LOCK };
}

// A bracket must be consistent: each pick is one of the two teams that pick says reach that game.
export function cleanBracket(raw) {
  const P = {};
  const src = (raw && raw.picks) || {};
  for (const g of BK_GAMES) {
    const v = src[g.id];
    if (v == null || v === "") continue;
    const n = Number(v);
    const a = side(g.a, P), b = side(g.b, P);
    if (!Number.isInteger(n) || (n !== a && n !== b)) throw new Error(`Pick for game ${g.id} is not one of the two teams in it.`);
    P[g.id] = n;
  }
  const out = { picks: P };
  const tb = raw && raw.tb;
  if (tb != null && tb !== "") {
    const n = Number(tb);
    if (!Number.isInteger(n) || n < 0 || n > BK_TB_MAX) throw new Error(`The tiebreaker must be a whole number from 0 to ${BK_TB_MAX}.`);
    out.tb = n;
  }
  return out;
}

export async function saveBracket(me, raw, now = Date.now()) {
  const cfg = await bracketCfg();
  if (cfg.off) return { status: 404, error: "No playoff bracket is open." };
  if (now >= Date.parse(cfg.lock)) return { status: 423, error: "The bracket locked. The site refused this save." };
  let data;
  try { data = cleanBracket(raw); } catch (e) { return { status: 400, error: e.message }; }
  await q(
    `insert into bracket_picks (player_id, season, data, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (player_id, season) do update set data = excluded.data, updated_at = now()`,
    [me.id, cfg.season, JSON.stringify(data)]
  );
  return { status: 200, data };
}

// Points: each right winner scores its round's value. Same math as the page.
export function bracketScore(data, res) {
  let pts = 0;
  for (const g of BK_GAMES) if (res[g.id] && data.picks && data.picks[g.id] === res[g.id]) pts += BK_PTS[g.r];
  return pts;
}

// Champions once every game and the title game total are in: most points, then the smaller tiebreaker miss. Ties share.
export function bracketChampions(cfg, rows, activeIds) {
  const res = cfg.res || {};
  if (!BK_GAMES.every((g) => res[g.id]) || !Number.isInteger(cfg.tb)) return null;
  const P = rows.filter((r) => activeIds.has(r.player_id) && bkCount(r.data));
  if (!P.length) return [];
  const sc = P.map((r) => ({ id: r.player_id, pts: bracketScore(r.data, res), miss: Math.abs((Number.isInteger(r.data.tb) ? r.data.tb : 0) - cfg.tb) }));
  const top = Math.max(...sc.map((x) => x.pts));
  const best = Math.min(...sc.filter((x) => x.pts === top).map((x) => x.miss));
  return sc.filter((x) => x.pts === top && x.miss === best).map((x) => x.id).sort();
}

export async function saveBracketChamps(cfg) {
  const rows = await q("select player_id, data from bracket_picks where season = $1", [cfg.season]);
  const active = new Set((await q("select id from players where not coalesce(removed, false)")).map((r) => r.id));
  const ch = bracketChampions(cfg, rows, active);
  cfg.champs = cfg.champs || {};
  if (ch) cfg.champs[cfg.season] = ch; else delete cfg.champs[cfg.season];
  return ch;
}

// What a login sees. kv bracket.off hides the contest (the test server starts with it off).
export async function bracketView(me, players, now = Date.now()) {
  const cfg = await bracketCfg();
  if (cfg.off) return null;
  const open = now < Date.parse(cfg.lock);
  const rows = await q("select player_id, data from bracket_picks where season = $1", [cfg.season]);
  const active = new Set(players.filter((p) => !p.removed).map((p) => p.id));
  const live = rows.filter((r) => active.has(r.player_id) && bkCount(r.data));
  const mineRow = rows.find((r) => r.player_id === me.id);
  const v = { season: cfg.season, field: cfg.field, lock: cfg.lock, open, mine: (mineRow && mineRow.data) || { picks: {} }, n: live.length, res: cfg.res || {}, tbAns: Number.isInteger(cfg.tb) ? cfg.tb : null, tbMax: BK_TB_MAX, champs: cfg.champs || {} };
  if (me.is_commish) v.entered = Object.fromEntries(live.map((r) => [r.player_id, bkCount(r.data) + (Number.isInteger(r.data.tb) ? 1 : 0)]));
  if (!open) v.picks = Object.fromEntries(live.map((r) => [r.player_id, r.data]));
  return v;
}
