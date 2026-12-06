// Army-Navy (item 31, real contest from Dec 6, 2026; Benton: "build Army Navy and open it up", lock 1:45 PM CT).
// One entry per picker per season: a predicted halftime score and a predicted final score, Army first. Straight up; the
// spread shows for information only. Winner order: the right winner, then the fewest points off the final (both teams'
// misses added), then the fewest off halftime. Exact ties share. No season points, no weekly win, no field goal.
// Entries save in an_picks as {ha, hn, fa, fn}. The server clock enforces the lock (423 at or after it). Before the lock a
// picker sees only their own entry and the count; every entry shows after it. The commissioner enters the halftime and
// final scores, and may enter the line and total for information (admin action "armynavy").
// Settings live in kv "armynavy" ({lock, line, total, res: {half: [army, navy], final: [army, navy]}, champs, off}).
import { q, getKv } from "./db.js";

export const AN_SEASON = 2026;
// Sat Dec 12, 2 PM CT on CBS at MetLife Stadium (Army West Point, May 27, 2026). Lock 1:45 PM CT, 15 minutes before.
export const AN_KICK = "2026-12-12T20:00:00Z";
export const AN_LOCK = "2026-12-12T19:45:00Z";
const KEYS = ["ha", "hn", "fa", "fn"];

export async function anCfg() {
  const c = (await getKv("armynavy", null)) || {};
  return { ...c, season: c.season || AN_SEASON, lock: c.lock || AN_LOCK, kick: c.kick || AN_KICK };
}

// All four scores, whole numbers 0 to 99. The final cannot be a tie, and a halftime score cannot top that team's final.
export function cleanAn(raw) {
  const out = {};
  for (const k of KEYS) {
    const n = Number(raw && raw[k]);
    if (raw == null || raw[k] === "" || raw[k] == null || !Number.isInteger(n) || n < 0 || n > 99) throw new Error("Enter all four scores as whole numbers from 0 to 99.");
    out[k] = n;
  }
  if (out.fa === out.fn) throw new Error("Football has no ties. Pick a winner in the final score.");
  if (out.ha > out.fa || out.hn > out.fn) throw new Error("A halftime score cannot be higher than that team's final score.");
  return out;
}

export async function saveAn(me, raw, now = Date.now()) {
  const cfg = await anCfg();
  if (cfg.off) return { status: 404, error: "Army-Navy is not open." };
  if (now >= Date.parse(cfg.lock)) return { status: 423, error: "Army-Navy locked. The site refused this save." };
  let data;
  try { data = cleanAn(raw); } catch (e) { return { status: 400, error: e.message }; }
  await q(
    `insert into an_picks (player_id, season, data, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (player_id, season) do update set data = excluded.data, updated_at = now()`,
    [me.id, cfg.season, JSON.stringify(data)]
  );
  return { status: 200, data };
}

// The ranking, the same as the page: right winner, then final points off, then halftime points off. Ties share.
export function anRank(rows, res) {
  const f = res && res.final, h = res && res.half;
  if (!f) return null;
  const sc = rows.map((r) => {
    const d = r.data;
    return { id: r.player_id, ok: (d.fa > d.fn) === (f[0] > f[1]), fm: Math.abs(d.fa - f[0]) + Math.abs(d.fn - f[1]), hm: h ? Math.abs(d.ha - h[0]) + Math.abs(d.hn - h[1]) : 0 };
  });
  sc.sort((a, b) => (b.ok - a.ok) || a.fm - b.fm || a.hm - b.hm);
  return sc;
}

export function anChampions(cfg, rows, activeIds) {
  const res = cfg.res || {};
  if (!res.final || !res.half) return null;
  const sc = anRank(rows.filter((r) => activeIds.has(r.player_id)), res);
  if (!sc || !sc.length) return [];
  const t = sc[0];
  return sc.filter((x) => x.ok === t.ok && x.fm === t.fm && x.hm === t.hm).map((x) => x.id).sort();
}

export async function saveAnChamps(cfg) {
  const rows = await q("select player_id, data from an_picks where season = $1", [cfg.season]);
  const active = new Set((await q("select id from players where not coalesce(removed, false)")).map((r) => r.id));
  const ch = anChampions(cfg, rows, active);
  cfg.champs = cfg.champs || {};
  if (ch) cfg.champs[cfg.season] = ch; else delete cfg.champs[cfg.season];
  return ch;
}

export async function anView(me, players, now = Date.now()) {
  const cfg = await anCfg();
  if (cfg.off) return null;
  const open = now < Date.parse(cfg.lock);
  const rows = await q("select player_id, data from an_picks where season = $1", [cfg.season]);
  const active = new Set(players.filter((p) => !p.removed).map((p) => p.id));
  const live = rows.filter((r) => active.has(r.player_id));
  const mineRow = rows.find((r) => r.player_id === me.id);
  const v = { season: cfg.season, lock: cfg.lock, kick: cfg.kick, open, mine: (mineRow && mineRow.data) || null, n: live.length, line: Number.isFinite(cfg.line) ? cfg.line : null, total: Number.isFinite(cfg.total) ? cfg.total : null, res: cfg.res || {}, champs: cfg.champs || {} };
  if (me.is_commish) v.entered = live.map((r) => r.player_id);
  if (!open) v.picks = Object.fromEntries(live.map((r) => [r.player_id, r.data]));
  return v;
}
