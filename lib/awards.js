// Award Watch (item 65): pick the winner of 6 national awards. Opened to every login Nov 18 (Benton).
// League contrarian scoring, done on the page: a right pick is worth pickers who picked that award / pickers who took the winner.
// Picks save in award_picks, one row per picker per season, as {awardKey: candidate name}. The server clock enforces the lock:
// any save at or after it gets 423. Before the lock a picker sees only their own picks and the entry count; every pick shows after it.
// Winners are entered by the commissioner (admin action "award") and saved in kv "awards" ({lock, res: {key: name}}).
import { q, one, getKv } from "./db.js";

export const AW_SEASON = 2026;
// Mon Nov 23, 10 PM CT, the night before most awards cut to three finalists (Benton, Nov 18). kv awards.lock overrides it.
export const AW_LOCK = "2026-11-24T04:00:00Z";
// Candidates (Nov 18 research): each award's projected top 10, most likely first. The first is the top pick (The Computer's).
// Dec 10: Leonard Moore added last on the Bednarik list. He is a Nov 24 finalist (ESPN release) who was not in the Nov 18 top 10,
// so a win by him can be entered. Nobody picked him, so a Moore win scores 0 for everyone. Added last so saved indexes keep their meaning.
// Finalists (f, Dec 10, Benton: gray out the rest): ESPN's Nov 24 release (Davey O'Brien, Doak Walker, Biletnikoff, Bednarik) and NCAA.com, Dec 7 (Heisman).
// A name not in f can no longer win. No f (Coach of the Year, which names no finalists) means nobody is out. Display only: scoring never reads f.
// Show times (ESPN release, Nov 24): The Home Depot College Football Awards Fri Dec 11, 7 to 9 PM ET on ESPN; Heisman Sat Dec 12, 7 PM ET on ABC.
export const AW_LIST = [
  {k:"heis",e:"🏆",n:"Heisman Trophy",f:["Devon Dampier","Gio Lopez","Darian Mensah","Jeremiah Smith"],what:"Most outstanding player",when:"Sat Dec 12 · 6 PM CT · ABC",c:[["Jeremiah Smith","WR","Ohio State"],["Darian Mensah","QB","Miami"],["Devon Dampier","QB","Utah"],["CJ Carr","QB","Notre Dame"],["Gunner Stockton","QB","Georgia"],["Drew Mestemaker","QB","Oklahoma State"],["Keelon Russell","QB","Alabama"],["Conner Weigman","QB","Houston"],["LaNorris Sellers","QB","South Carolina"],["Gio Lopez","QB","Wake Forest"]]},
  {k:"qb",e:"🎯",n:"Davey O'Brien Award",f:["Devon Dampier","Darian Mensah","Gio Lopez"],what:"Best quarterback",when:"Fri Dec 11 · 6 PM CT · ESPN",c:[["Darian Mensah","QB","Miami"],["Devon Dampier","QB","Utah"],["CJ Carr","QB","Notre Dame"],["Gunner Stockton","QB","Georgia"],["Drew Mestemaker","QB","Oklahoma State"],["Conner Weigman","QB","Houston"],["Keelon Russell","QB","Alabama"],["Gio Lopez","QB","Wake Forest"],["LaNorris Sellers","QB","South Carolina"],["Trinidad Chambliss","QB","Ole Miss"]]},
  {k:"rb",e:"🏃",n:"Doak Walker Award",f:["DeSean Bishop","Aiden Flora","Nate Sheppard"],what:"Best running back",when:"Fri Dec 11 · 6 PM CT · ESPN",c:[["Jahiem White","RB","North Texas"],["DeSean Bishop","RB","Tennessee"],["Jadan Baugh","RB","Florida"],["Wayne Knight","RB","UCLA"],["Dylan Riley","RB","Boise State"],["Cam Cook","RB","West Virginia"],["Caleb Hawkins","RB","Oklahoma State"],["Jamal Roberts","RB","Missouri"],["Aiden Flora","RB","Iowa State"],["Nate Sheppard","RB","Duke"]]},
  {k:"wr",e:"🙌",n:"Biletnikoff Award",f:["Jesse Legree","Jeremiah Smith","Malachi Toney"],what:"Best receiver",when:"Fri Dec 11 · 6 PM CT · ESPN",c:[["Jeremiah Smith","WR","Ohio State"],["Malachi Toney","WR","Miami"],["Collin Dixon","WR","Illinois"],["Jesse Legree","WR","Oregon State"],["Easton Messer","WR","Florida Atlantic"],["Umari Hatcher","WR","Syracuse"],["Justin Bowick","WR","Oklahoma State"],["Charlie Becker","WR","Indiana"],["Cayden Lee","WR","Missouri"],["Jackson Harris","WR","LSU"]]},
  {k:"def",e:"🛡️",n:"Bednarik Award",f:["Colin Simmons","Leonard Moore","Chris Cole"],what:"Defensive player of the year",when:"Fri Dec 11 · 6 PM CT · ESPN",c:[["Colin Simmons","EDGE","Texas"],["Xavier Lewis","DT","North Carolina"],["A.J. Holmes Jr.","DT","Texas Tech"],["Gideon Lampron","LB","Colorado"],["Ashton Hampton","CB","Clemson"],["Chris Cole","LB","Georgia"],["KJ Bolden","DB","Georgia"],["Sammy Omosigho","LB","UCLA"],["Xavier Gilliam","DL","Tennessee"],["Tobi Osunsanmi","DL","Indiana"],["Leonard Moore","CB","Notre Dame"]]},
  {k:"coach",e:"📋",n:"Coach of the Year",what:"The Home Depot Award",when:"Fri Dec 11 · 6 PM CT · ESPN",c:[["Morgan Scalley","","Utah"],["Bob Chesney","","UCLA"],["Jake Dickert","","Wake Forest"],["Mario Cristobal","","Miami"],["Marcus Freeman","","Notre Dame"],["Kirby Smart","","Georgia"],["Spencer Danielson","","Boise State"],["Manny Diaz","","Duke"],["Eric Morris","","Oklahoma State"],["Charles Huff","","Memphis"]]}];

// Heisman points: 3 for a first place vote, 2 for second, 1 for third; about 930 ballots, so about 2,790 at most.
export const AW_TB_MAX = 3000;
// Awards picked on a sheet, without the tiebreaker.
export const awCount = (d) => Object.keys(d || {}).filter((k) => k !== "tb").length;

// Winners filled from code (Dec 11, Benton: "get the access you need"). Claude could not reach the live site or Neon that night,
// so tonight's five winners ship here. A winner the commissioner enters on the Awards tab always wins over this fill;
// clearing one on the tab brings the fill back (enter a different name instead, or delete it here).
// Sources: ESPN show Fri Dec 11; KCRG and Cyclone Fanatic (Flora), Atlanta News First and On3 (Cole), Yahoo (Dampier, Smith),
// ESPN video and CBS (Dickert).
export const AW_RES_FILL = { qb: "Devon Dampier", rb: "Aiden Flora", wr: "Jeremiah Smith", def: "Chris Cole", coach: "Jake Dickert" };

export async function awardCfg() {
  const cfg = (await getKv("awards", null)) || {};
  // Tests (dev/test.mjs sets AW_NO_FILL) start from no winners.
  if (!process.env.AW_NO_FILL) cfg.res = { ...AW_RES_FILL, ...(cfg.res || {}) };
  return cfg;
}
export const awardLock = (cfg) => (cfg && cfg.lock) || AW_LOCK;

// Keep only known awards and known candidates.
export function cleanAwardPicks(raw) {
  const out = {};
  for (const a of AW_LIST) {
    const v = raw && raw[a.k];
    if (v == null || v === "") continue;
    if (!a.c.some((c) => c[0] === v)) throw new Error(`${v} is not on the ${a.n} list.`);
    out[a.k] = v;
  }
  // Tiebreaker (Nov 20, Benton): the Heisman winner's total points. Blank counts as 0, like the weekly tiebreaker.
  const tb = raw && raw.tb;
  if (tb != null && tb !== "") {
    const n = Number(tb);
    if (!Number.isInteger(n) || n < 0 || n > AW_TB_MAX) throw new Error(`The tiebreaker must be a whole number from 0 to ${AW_TB_MAX.toLocaleString("en-US")}.`);
    out.tb = n;
  }
  return out;
}

export async function saveAwardPicks(me, raw, now = Date.now()) {
  const cfg = await awardCfg();
  if (now >= Date.parse(awardLock(cfg))) return { status: 423, error: "Award Watch locked. The site refused this save." };
  let data;
  try { data = cleanAwardPicks(raw); } catch (e) { return { status: 400, error: e.message }; }
  await q(
    `insert into award_picks (player_id, season, data, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (player_id, season) do update set data = excluded.data, updated_at = now()`,
    [me.id, AW_SEASON, JSON.stringify(data)]
  );
  return { status: 200, data };
}

// Champions (career stat, Benton Nov 20): once all six winners are in, the same scoring as the page:
// a right pick is worth pickers on that award / pickers on the winner (one decimal), then the smaller Heisman
// points miss (blank = 0) once the commissioner enters it. Active pickers only. Exact ties share. Null until final.
export function awardChampions(cfg, rows, activeIds) {
  const res = (cfg && cfg.res) || {};
  if (!AW_LIST.every((a) => res[a.k])) return null;
  const P = rows.filter((r) => activeIds.has(r.player_id) && awCount(r.data));
  const ans = Number.isInteger(cfg.tb) ? cfg.tb : null;
  const sc = P.map((r) => {
    let pts = 0;
    for (const a of AW_LIST) {
      const on = P.filter((x) => x.data[a.k] === res[a.k]).length;
      if (r.data[a.k] === res[a.k] && on) pts += Math.round((P.filter((x) => x.data[a.k]).length / on) * 10) / 10;
    }
    return { id: r.player_id, pts: Math.round(pts * 10) / 10, miss: ans == null ? 0 : Math.abs((Number.isInteger(r.data.tb) ? r.data.tb : 0) - ans) };
  });
  if (!sc.length) return [];
  const top = Math.max(...sc.map((x) => x.pts));
  const best = Math.min(...sc.filter((x) => x.pts === top).map((x) => x.miss));
  return sc.filter((x) => x.pts === top && x.miss === best).map((x) => x.id).sort();
}

// Save this season's champions in kv awards.champs ({season: [ids]}), or clear them while not final.
export async function saveAwardChamps(cfg) {
  const rows = await q("select player_id, data from award_picks where season = $1", [AW_SEASON]);
  const active = new Set((await q("select id from players where not coalesce(removed, false)")).map((r) => r.id));
  const ch = awardChampions(cfg, rows, active);
  cfg.champs = cfg.champs || {};
  if (ch) cfg.champs[AW_SEASON] = ch; else delete cfg.champs[AW_SEASON];
  return ch;
}

// What a login sees. Before the lock: the list, your picks, and the count of pickers in (the commissioner also gets who
// is in and how many awards each picked, never names picked). After the lock: every active picker's picks.
export async function awardsView(me, players, now = Date.now()) {
  const cfg = await awardCfg();
  const lock = awardLock(cfg);
  const open = now < Date.parse(lock);
  const rows = await q("select player_id, data from award_picks where season = $1", [AW_SEASON]);
  const active = new Set(players.filter((p) => !p.removed).map((p) => p.id));
  const live = rows.filter((r) => active.has(r.player_id) && awCount(r.data));
  const mineRow = rows.find((r) => r.player_id === me.id);
  const v = { season: AW_SEASON, lock, open, list: AW_LIST, mine: (mineRow && mineRow.data) || {}, n: live.length, res: cfg.res || {}, tbAns: Number.isInteger(cfg.tb) ? cfg.tb : null, tbMax: AW_TB_MAX, champs: cfg.champs || {} };
  if (me.is_commish) {
    v.entered = Object.fromEntries(live.map((r) => [r.player_id, awCount(r.data)]));
    v.tbIn = live.filter((r) => Number.isInteger(r.data.tb)).map((r) => r.player_id);
  }
  if (!open) v.picks = Object.fromEntries(live.map((r) => [r.player_id, r.data]));
  return v;
}
