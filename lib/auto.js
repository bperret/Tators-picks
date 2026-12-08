// Weekly automation: build the slate, open picks, pull scores, mark the week final,
// refresh rankings and team ATS records. Each job has a manual fallback in the
// Commissioner view, and any failure is saved as a flag the commissioner sees.
import { q, one, getKv, setKv, addLog } from "./db.js";
import { getConfig, getWeek, putWeek, saveDraft, snapshotRankings, effectiveStatus, validateWeek } from "./league.js";
import { captureRobo, roboTakesInputs } from "./robo.js";
import { canon } from "./teams.js";
import * as espn from "./espn.js";
import * as backup from "./backup.js";
import { fetchRedditPoll } from "./polls.js";
import { fetchRatings } from "./ratings.js";
import { bowlCfg, bowlsDue, bowlScoresJob } from "./bowls.js";

export const JOB_NAMES = ["preview", "slate", "refresh", "open", "scores", "rankings", "ats", "gamelog", "lines", "ratings", "bowls"];
const LABEL = { preview: "Build the preview", slate: "Build the slate", refresh: "Refresh lines", open: "Open picks", scores: "Pull scores", rankings: "Refresh rankings", ats: "Update team ATS records", gamelog: "Fill the team game log", lines: "Fill old lines", ratings: "Update SP+ and VSiN (button only)", bowls: "Pull bowl scores" };
const FALLBACK = {
  preview: "Tap Build preview to try again. Pickers see no preview until it works.",
  slate: "Tap Build from ESPN to try again, or paste a slate in Load a slate.",
  refresh: "The saved lines stay as they were. Tap Refresh lines to try again.",
  open: "Tap Open picks.",
  scores: "Tap Pull scores to try again, or enter scores by hand in Scores.",
  rankings: "Tap Refresh rankings to try again, or paste rankings in Update rankings. For the r/CFB poll, copy its table from poll.redditcfb.com and paste it there.",
  ats: "Team ATS records stay as they were. Tap Update ATS to try again.",
  gamelog: "Team stats stay as they were. Tap Fill game log to try again.",
  lines: "Games without a line count for points only. Tap Fill lines to try again.",
  ratings: "The saved ratings stay as they were. Tap Update ratings to try again later, or paste ratings JSON in Manual backups.",
  bowls: "Tap Pull bowl scores to try again, or enter the final on the Bowls tab.",
};
const STALE_MS = 12 * 3600e3; // GitHub often runs hours apart, so only a long silence means trouble
// A run that had nothing to do. It reports why, and the panel does not call it "Worked."
const idle = (msg) => ({ idle: true, msg });
const stWord = (st) => ({ draft: "a draft", open: "open for picks", locked: "locked", final: "final" }[st] || st);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---------- Central time ----------
const TZ = "America/Chicago";
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function ct(ms) {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" }).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, min: +o.minute, dow: DOW.indexOf(o.weekday) };
}
// The UTC time of a Central wall-clock time.
export function ctToUtc(y, m, d, h, min) {
  for (const off of [5, 6]) {
    const t = Date.UTC(y, m - 1, d, h + off, min);
    const p = ct(t);
    if (p.h === h && p.d === d) return t;
  }
  return Date.UTC(y, m - 1, d, h + 6, min);
}
const dayKey = (p) => `${p.y}${String(p.m).padStart(2, "0")}${String(p.d).padStart(2, "0")}`;
// The coming Saturday in Central time (today, if today is Saturday).
export function nextSaturday(now) {
  const p = ct(now);
  const t = Date.UTC(p.y, p.m - 1, p.d + ((6 - p.dow + 7) % 7));
  const s = new Date(t);
  const q2 = { y: s.getUTCFullYear(), m: s.getUTCMonth() + 1, d: s.getUTCDate() };
  return { ...q2, key: dayKey(q2) };
}
const ctDayKey = (iso) => dayKey(ct(Date.parse(iso)));
const fmtShort = (ms) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric", year: "numeric" });

// ---------- status store ----------
async function loadAuto() {
  const a = await getKv("auto", {});
  return { lastTick: null, runs: {}, flags: [], dismissed: [], ...a };
}
const saveAuto = (a) => setKv("auto", { ...a, dismissed: a.dismissed.slice(-200) });

function clearJob(a, job) {
  a.flags = a.flags.filter((f) => f.job !== job);
}
function addFlag(a, job, level, msg, key = `${job}:${msg}`) {
  if (a.dismissed.includes(key) || a.flags.some((f) => f.key === key)) return;
  a.flags.push({ key, job, level, msg, at: new Date().toISOString() });
}

// One run at a time, even when the schedule, a page visit, and a button press overlap.
async function takeLock(ms = 120e3) {
  const until = new Date(Date.now() + ms).toISOString();
  const rows = await q(
    `insert into kv (key, value) values ('autolock', $1::jsonb)
     on conflict (key) do update set value = excluded.value
     where (kv.value->>'until')::timestamptz < now()
     returning key`,
    [JSON.stringify({ until })]
  );
  return rows.length > 0;
}
const freeLock = () => q("delete from kv where key = 'autolock'");

// Commissioner changes to a week or to automation status hold the same lock as the jobs (item 63), so a
// hand score saved during a scores run is never overwritten by the job's copy of the week. Waits a short
// while for a running job, then gives up. Returns { busy: true } if the lock never came free.
export async function withJobLock(fn, { waitMs = 20e3, stepMs = 500 } = {}) {
  const end = Date.now() + waitMs;
  while (!(await takeLock())) {
    if (Date.now() >= end) return { busy: true };
    await new Promise((r) => setTimeout(r, stepMs));
  }
  try {
    return { value: await fn() };
  } finally {
    await freeLock();
  }
}

// ---------- helpers ----------
async function allWeeks() {
  return (await q("select data from weeks order by id")).map((r) => r.data);
}
async function rememberTeamIds(games) {
  const m = await getKv("teamIds", {});
  let n = 0;
  for (const g of games) for (const s of [g.away, g.home]) if (s.teamId && s.name && m[s.teamId] !== s.name) { m[s.teamId] = s.name; n++; }
  if (n) await setKv("teamIds", m);
  return m;
}
async function limitAll(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = { ok: true, v: await fn(items[k]) }; } catch (e) { out[k] = { ok: false, e }; } }
  }));
  return out;
}
const gameName = (g) => `${g.away} at ${g.home}`;

// ---------- slate ranks: AP, then CFP ----------
// Benton, Nov 28: the slate ranks teams by the AP poll until the CFP committee releases its rankings
// for that week, then by the CFP rankings. The Monday preview and the Tuesday 1 p.m. build come before
// the Tuesday night release, so they use AP. A CFP release that lands while the week is still an
// automatic draft rebuilds the draft with the CFP ranks (cfpReslate), unless it has swaps.
// "That week" means released from the Sunday before the slate's Saturday to its 11 a.m. start.
const CFP_SLACK = 8 * 864e5;
function weekStartOf(sat) {
  const d = new Date(Date.UTC(sat.y, sat.m - 1, sat.d - 6));
  return ctToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0);
}
// seenAt is when the rankings job first saw this list. ESPN's own date backs it up, and also stops
// an old list (last season's final rankings in August) from counting the first time the site sees it.
export function cfpFresh(cfp, sat, seenAt) {
  if (!cfp || !Array.isArray(cfp.teams) || !cfp.teams.length) return false;
  const start = weekStartOf(sat), end = ctToUtc(sat.y, sat.m, sat.d, 11, 0);
  const dt = Date.parse(cfp.date || cfp.stamp), seen = seenAt ? Date.parse(seenAt) : NaN;
  if (Number.isFinite(seen)) return seen >= start && seen < end && (!Number.isFinite(dt) || (dt >= start - CFP_SLACK && dt < end));
  return Number.isFinite(dt) && dt >= start && dt < end;
}
// A rank lookup from one poll: by ESPN team id, then by school name.
function pollRanks(poll) {
  const by = {};
  for (const t of (poll && poll.teams) || []) { if (t.teamId) by[t.teamId] = t.rank; by["n:" + canon(t.team)] = t.rank; }
  return by;
}

// ---------- Conference Champion Week (item 1, Nov 29) ----------
// The Saturday in config.confChampSats for the season makes that week Conference Champion Week: its slate is
// every FBS title game on the Friday and the Saturday (ESPN's game note says "Championship"; a game between two
// teams of the same conference fills in if a note is missing), ordered best game first: the two ranks added
// (unranked counts as 26), then the better single rank, then kickoff. Slot 1 is the tiebreaker game. One lock
// covers the week, CC_LEAD minutes before the first kickoff. The week keeps origDeadline on Saturday 10:15 so it
// stays tied to its Saturday (open time, Survivor run, "this Saturday" lookups).
const CC_LEAD = 15;
export function isConfChampSat(cfg, sat) {
  const m = (cfg && cfg.confChampSats) || {};
  return Object.values(m).includes(sat.key);
}
function dayBeforeSat(sat) {
  const d = new Date(Date.UTC(sat.y, sat.m - 1, sat.d - 1));
  const q2 = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  return { ...q2, key: dayKey(q2) };
}
function ccOrder(rankOf) {
  const r = (g, s) => { const v = rankOf(g, s); return v && v < 99 ? v : 26; };
  return (x, y) => (r(x, "away") + r(x, "home")) - (r(y, "away") + r(y, "home")) || Math.min(r(x, "away"), r(x, "home")) - Math.min(r(y, "away"), r(y, "home")) || Date.parse(x.kickoff) - Date.parse(y.kickoff);
}
export function ccDeadline(games) {
  const first = Math.min(...games.map((g) => Date.parse(g.kickoff)));
  const t = first - CC_LEAD * 60e3;
  return new Date(Math.floor(t / 300e3) * 300e3).toISOString();
}
// The CT days a week's games are played on: Saturday, plus Friday for Conference Champion Week.
function weekDays(w) {
  const sat = ctDayKey(w.origDeadline || w.deadline);
  if (!w.confChamp) return [sat];
  return [...new Set([...w.games.map((g) => ctDayKey(g.kickoff)), sat])].sort();
}
async function boardForDays(keys) {
  const sbs = [];
  for (const k of keys) sbs.push(await espn.scoreboardForDate(k));
  const seen = new Set(), games = [];
  for (const sb of sbs) for (const g of sb.games) if (!seen.has(g.espnId)) { seen.add(g.espnId); games.push(g); }
  return { ...sbs[sbs.length - 1], games };
}

// ---------- job: build the slate ----------
// League rule: 5 top ranked games (ranked against ranked first), then the 5 tightest lines
// among the other games with a ranked team. Saturday games at 11 a.m. CT or later only.
// Ranks: AP, or CFP once that week's CFP rankings are out (see above).
export function chooseGames(cands, rankOf) {
  const best = (g) => Math.min(rankOf(g, "away") || 99, rankOf(g, "home") || 99);
  const both = (g) => !!(rankOf(g, "away") && rankOf(g, "home"));
  const sum = (g) => (rankOf(g, "away") || 99) + (rankOf(g, "home") || 99);
  const elig = cands.filter((g) => rankOf(g, "away") || rankOf(g, "home"));
  const top = [...elig].sort((x, y) => both(y) - both(x) || best(x) - best(y) || sum(x) - sum(y)).slice(0, 5);
  const rest = elig.filter((g) => !top.includes(g)).sort((x, y) => Math.abs(x.homeLine) - Math.abs(y.homeLine) || best(x) - best(y));
  return { chosen: [...top, ...rest.slice(0, 5)], eligible: elig };
}

// The coming Saturday from ESPN: its week, ranks, and the 10 games the slate rule picks.
// The slate job and the preview job share this. Slate warnings stay with the slate.
async function gatherSlate(ctx, sat, weeks, job) {
  const { a } = ctx;
  const sb = await espn.scoreboardForDate(sat.key);
  // A date lookup can leave the week off the top of ESPN's answer. Each game still carries
  // its own week and season, so take the most common one among that Saturday's games.
  const satGames = sb.games.filter((g) => ctDayKey(g.kickoff) === sat.key);
  const most = (vals) => { const n = {}; let best = null; for (const v of vals) if (v) { n[v] = (n[v] || 0) + 1; if (best == null || n[v] > n[best]) best = v; } return best == null ? null : Number(best); };
  if (!sb.week) sb.week = most(satGames.map((g) => g.week));
  if (!sb.season) sb.season = most(satGames.map((g) => g.season)) || ctx.cfg.season || sat.y;
  if (!sb.seasonType) sb.seasonType = most(satGames.map((g) => g.seasonType));
  if (!sb.week) {
    // Last resort: the week after the latest regular-season week already on the site.
    const prev = weeks.filter((w) => Date.parse(w.origDeadline || w.deadline) < Date.parse(sat.key.replace(/(\d{4})(\d\d)(\d\d)/, "$1-$2-$3"))).sort((x, y) => y.week - x.week)[0];
    if (prev) { sb.week = prev.week + 1; addFlag(a, job, "warn", `ESPN did not say which week ${sat.m}/${sat.d} is, so it was named Week ${sb.week}, the week after Week ${prev.week}. Check it.`); }
  }
  const cc = isConfChampSat(ctx.cfg, sat);
  if (sb.seasonType && sb.seasonType !== 2 && !cc) return { skip: "No regular season games that Saturday. Bowls run as a separate contest." };
  if (cc && sb.seasonType && sb.seasonType !== 2) addFlag(a, job, "warn", `ESPN lists Conference Champion Week as season type ${sb.seasonType}, not the regular season. It was built anyway as Week ${sb.week}. Check the week number.`);
  if (!sb.week || !sb.season) throw new Error("ESPN did not say which week that Saturday is.");
  await rememberTeamIds(sb.games);

  let apById = null, pollNote = "", ranks = "espn", ranksAsOf = null;
  try {
    const polls = await espn.fetchPolls();
    const R = await getKv("rankings", null), old = R && R.cfp;
    const seen = !polls.cfp ? null : old && old.stamp === polls.cfp.stamp ? old.seenAt || null : new Date(ctx.now).toISOString();
    const useCfp = cfpFresh(polls.cfp, sat, seen);
    const poll = useCfp ? polls.cfp : polls.ap;
    apById = pollRanks(poll);
    ranks = useCfp ? "cfp" : "ap"; ranksAsOf = poll.asOf;
    pollNote = `${useCfp ? "CFP rankings" : "AP poll"} of ${poll.asOf}`;
  } catch (e) {
    addFlag(a, job, "warn", `The AP poll did not load (${e.message}). Ranks came from ESPN's scoreboard instead. Check them before you open picks.`);
    pollNote = "ESPN scoreboard ranks";
  }
  const rankOf = (g, s) => (apById ? apById[g[s].teamId] || apById["n:" + canon(g[s].name)] || null : g[s].rank);

  if (cc) return ccSlate(ctx, sat, sb, rankOf, job, { pollNote, ranks, ranksAsOf });

  const start = ctToUtc(sat.y, sat.m, sat.d, 11, 0);
  const pre = sb.games.filter((g) => ctDayKey(g.kickoff) === sat.key && Date.parse(g.kickoff) >= start && g.state === "pre" && !g.dead);
  const noLine = pre.filter((g) => g.rawLine == null && (rankOf(g, "away") || rankOf(g, "home")));
  if (noLine.length && job === "slate") addFlag(a, "slate", "warn", `No line yet for ${noLine.map((g) => g.away.name + " at " + g.home.name).join(", ")}. Those games were left out.`);
  const cands = pre.filter((g) => g.rawLine != null).map((g) => ({ ...g, homeLine: espn.halfPoint(g.rawLine, g.homeFavored) }));
  if (job === "slate") for (const g of cands) if (g.rawLine === 0) addFlag(a, "slate", "warn", `${g.away.name} at ${g.home.name} was a pick'em. ${g.homeFavored ? g.away.name : g.home.name} got the half point. Check it.`);

  const { chosen, eligible } = chooseGames(cands, rankOf);
  if (!chosen.length) throw new Error("ESPN has no Saturday games with a ranked team and a line yet.");
  if (chosen.length < 10) addFlag(a, job, "warn", `Only ${chosen.length} games qualified this week.`);
  return { sb, rankOf, chosen, eligible, pollNote, ranks, ranksAsOf };
}


async function ccSlate(ctx, sat, sb, rankOf, job, polls) {
  const { a } = ctx;
  const fri = dayBeforeSat(sat);
  const fb = await espn.scoreboardForDate(fri.key);
  await rememberTeamIds(fb.games);
  const days = new Set([fri.key, sat.key]);
  const all = [...fb.games, ...sb.games].filter((g, i, arr) => days.has(ctDayKey(g.kickoff)) && arr.findIndex((x) => x.espnId === g.espnId) === i);
  let title = all.filter((g) => /championship/i.test(g.note || ""));
  {
    // A missing note: two teams from the same conference on title weekend is a title game.
    const R = await getKv("rankings", null), map = {};
    for (const t of (R && R.ats && R.ats.teams) || []) if (t && t.team && t.conf && !/independ/i.test(t.conf)) map[canon(t.team)] = t.conf;
    const extra = all.filter((g) => !title.includes(g) && map[canon(g.away.name)] && map[canon(g.away.name)] === map[canon(g.home.name)]);
    if (extra.length) addFlag(a, job, "warn", `ESPN did not mark ${extra.map((g) => g.away.name + " vs " + g.home.name).join(", ")} as a title game. ${extra.length === 1 ? "It was" : "They were"} added because both teams share a conference. Check them.`);
    title = title.concat(extra);
  }
  const live = title.filter((g) => g.state === "pre" && !g.dead);
  const noLine = live.filter((g) => g.rawLine == null);
  if (noLine.length) addFlag(a, job, "warn", `No line yet for ${noLine.map((g) => g.away.name + " vs " + g.home.name).join(", ")}. ${noLine.length === 1 ? "That title game was" : "Those title games were"} left out. Rebuild from ESPN once it has a line.`);
  const cands = live.filter((g) => g.rawLine != null).map((g) => ({ ...g, homeLine: espn.halfPoint(g.rawLine, g.homeFavored) }));
  if (job === "slate") for (const g of cands) if (g.rawLine === 0) addFlag(a, "slate", "warn", `${g.away.name} vs ${g.home.name} was a pick'em. ${g.homeFavored ? g.away.name : g.home.name} got the half point. Check it.`);
  cands.sort(ccOrder(rankOf));
  if (!cands.length) throw new Error("ESPN has no conference title games with a line yet.");
  if (cands.length > 10) addFlag(a, job, "warn", `ESPN listed ${cands.length} title games. The best 10 were kept: check the list.`);
  const chosen = cands.slice(0, 10);
  if (chosen.length < 10) addFlag(a, job, "warn", `Only ${chosen.length} conference title games had a line.`);
  return { sb, rankOf, chosen, eligible: chosen, cc: true, ...polls };
}

async function slateJob(ctx) {
  const { a, now } = ctx;
  const sat = nextSaturday(now);
  const weeks = await allWeeks();
  const existing = weeks.find((w) => ctDayKey(w.origDeadline || w.deadline) === sat.key);
  if (existing && !(ctx.force && effectiveStatus(existing, now) === "draft")) {
    const st = effectiveStatus(existing, now);
    return idle(`Skipped: Week ${existing.week} was already ${stWord(st)}, so nothing was built.${st === "draft" ? " Rebuild from ESPN in This week replaces it and drops any swaps." : ""}`);
  }
  clearJob(a, "slate");
  const got = await gatherSlate(ctx, sat, weeks, "slate");
  if (got.skip) { a.slateSkip = sat.key; return idle(`Skipped: ${got.skip}`); }
  const { sb, rankOf, chosen, eligible, pollNote, ranks, ranksAsOf } = got;

  const toGame = (g, slot) => ({
    id: "e" + g.espnId, espnId: g.espnId, ...(slot ? { slot } : {}),
    away: g.away.name, awayRank: rankOf(g, "away") || 99, home: g.home.name, homeRank: rankOf(g, "home") || 99,
    homeLine: g.homeLine, kickoff: g.kickoff, neutral: g.neutral, ...(g.total != null ? { total: g.total } : {}),
  });
  // The Computer's line: ESPN FPI's projected margin for each game.
  const pool = eligible.map((g) => toGame(g));
  const lines = await limitAll(pool, 6, (g) => espn.fpiModelLine(g.espnId, eligible.find((x) => "e" + x.espnId === g.id).home.teamId));
  pool.forEach((g, i) => { if (lines[i].ok) { g.modelLine = lines[i].v; g.modelSource = "ESPN FPI"; } });
  const games = chosen.map((g, i) => ({ ...pool.find((p) => p.id === "e" + g.espnId), slot: i + 1 }));
  const missing = games.filter((g) => g.modelLine == null);
  if (missing.length) addFlag(a, "slate", "warn", `The Computer has no FPI line for ${missing.map(gameName).join(", ")}. It sits out ${missing.length === 1 ? "that game" : "those games"}.`);

  const cfg = ctx.cfg;
  const satLock = new Date(ctToUtc(sat.y, sat.m, sat.d, 10, 15)).toISOString();
  const week = {
    id: `${sb.season}-w${String(sb.week).padStart(2, "0")}`, season: sb.season, week: sb.week,
    deadline: got.cc ? ccDeadline(games) : satLock, scored: true,
    source: `${got.cc ? "Conference Champion Week: every FBS title game, Friday and Saturday. " : ""}Lines: DraftKings via ESPN, ${fmtShort(now)}. Ranks: ${pollNote}. Model lines: ESPN FPI.`,
    games, pool, auto: true, builtAt: new Date(now).toISOString(), ranks, ...(ranksAsOf ? { ranksAsOf } : {}),
    ...(got.cc ? { confChamp: true, origDeadline: satLock } : {}),
  };
  const errs = validateWeek(week);
  if (errs.length) throw new Error("The built slate failed checks: " + errs.slice(0, 3).join(" "));
  if (existing && existing.id !== week.id) throw new Error(`ESPN calls that Saturday week ${sb.week}, but the loaded draft is week ${existing.week}.`);
  await saveDraft(week);
  if (ctx.why === "cfp") {
    const had = new Set(existing.games.map((g) => g.id)), has = new Set(games.map((g) => g.id));
    const inG = games.filter((g) => !had.has(g.id)).map(gameName), outG = existing.games.filter((g) => !has.has(g.id)).map(gameName);
    const diff = inG.length ? `In: ${inG.join(", ")}. Out: ${outG.join(", ")}.` : "Same 10 games, ranks and order updated.";
    await addLog(ctx.by, "Rebuilt the draft with the CFP rankings", `Week ${week.week}, ${pollNote}. ${diff}`);
    return `Rebuilt the Week ${week.week} draft with the ${pollNote}. ${diff}`;
  }
  await addLog(ctx.by, existing ? "Rebuilt the draft from ESPN" : "Built the slate from ESPN", `${got.cc ? "Conference Champion Week" : "Week " + week.week}: ${games.map((g) => g.away + " at " + g.home).join(", ")}`);
  const lockSay = got.cc ? ` Picks lock ${new Date(Date.parse(week.deadline)).toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" })} CT, before the first kickoff.` : "";
  const what = got.cc ? `the Conference Champion Week (Week ${week.week}) draft with ${games.length} title games` : `the Week ${week.week} draft with ${games.length} games`;
  return existing ? `Rebuilt ${what}. Any swaps were dropped.${lockSay}` : `Built ${what}.${lockSay}`;
}

// ---------- job: preview ----------
// Likely games and current lines for pickers before the slate is set. It saves no week, so it
// takes no picks and touches no standings. Once a draft exists, the page's preview reads the draft.
async function previewJob(ctx) {
  const { a, now } = ctx;
  const sat = nextSaturday(now);
  const weeks = await allWeeks();
  const existing = weeks.find((w) => ctDayKey(w.origDeadline || w.deadline) === sat.key);
  if (existing) {
    const st = effectiveStatus(existing, now);
    return idle(st === "draft" ? `Skipped: Week ${existing.week} was already a draft, so pickers saw its games as the preview.` : `Skipped: Week ${existing.week} was already ${stWord(st)}, so no preview was needed.`);
  }
  const got = await gatherSlate(ctx, sat, weeks, "preview");
  if (got.skip) { a.previewSkip = sat.key; return idle(`Skipped: ${got.skip}`); }
  const { sb, rankOf, chosen } = got;
  const old = await getKv("preview", null);
  const pvG = chosen.map((g) => ({ kickoff: g.kickoff }));
  const prev = old && old.key === sat.key ? Object.fromEntries(old.games.map((g) => [g.id, g.homeLine])) : null;
  // The first line seen for each game. Line moved tags compare to this, and repulls never change it.
  const first = { ...(prev ? old.first || prev : {}) };
  for (const g of chosen) if (first["e" + g.espnId] == null) first["e" + g.espnId] = g.homeLine;
  await setKv("preview", {
    id: `${sb.season}-w${String(sb.week).padStart(2, "0")}`, key: sat.key, week: sb.week,
    deadline: got.cc ? ccDeadline(pvG) : new Date(ctToUtc(sat.y, sat.m, sat.d, 10, 15)).toISOString(), ...(got.cc ? { confChamp: true } : {}), linesAt: new Date(now).toISOString(), first,
    games: chosen.map((g, i) => ({ id: "e" + g.espnId, slot: i + 1, away: g.away.name, awayRank: rankOf(g, "away") || 99, home: g.home.name, homeRank: rankOf(g, "home") || 99, homeLine: g.homeLine, kickoff: g.kickoff, neutral: g.neutral })),
  });
  if (!prev) return `Built the Week ${sb.week} preview with ${chosen.length} games.`;
  const moved = chosen.filter((g) => prev["e" + g.espnId] != null && prev["e" + g.espnId] !== g.homeLine).length;
  const fresh = chosen.filter((g) => prev["e" + g.espnId] == null).length;
  return `Repulled the Week ${sb.week} preview: ${chosen.length} games, ${moved ? plural(moved, "line") + " moved" : "no line moved"}${fresh ? `, ${plural(fresh, "game")} changed` : ""}.`;
}

// ---------- job: refresh lines ----------
// Lines stay editable only while the week is a draft. Once picks open they are final.
async function refreshDraft(ctx, w) {
  const { a, now } = ctx;
  const games = w.games.filter((g) => g.espnId);
  const sb = await boardForDays(weekDays(w));
  const byId = Object.fromEntries(sb.games.map((g) => [g.espnId, g]));
  const update = (g) => {
    const e = byId[g.espnId];
    if (!e || e.rawLine == null) return null;
    const next = espn.halfPoint(e.rawLine, e.homeFavored), old = g.homeLine;
    const totalMoved = e.total != null && g.total != null && e.total !== g.total;
    if (e.total != null) g.total = e.total;
    g.homeLine = next;
    return { old, next, pk: e.rawLine === 0, totalMoved };
  };
  const moved = [], missing = [];
  let totals = 0;
  for (const g of games) {
    const r = update(g);
    if (!r) missing.push(g);
    else {
      if (r.next !== r.old) moved.push(`${gameName(g)} ${r.old} to ${r.next}`);
      if (r.totalMoved) totals++;
      if (r.pk) addFlag(a, "refresh", "warn", `${gameName(g)} is now a pick'em, so it got the half point. Check it.`);
    }
  }
  for (const g of w.pool || []) if (g.espnId) update(g);
  if (missing.length) addFlag(a, "refresh", "warn", `ESPN has no line now for ${missing.map(gameName).join(", ")}. ${missing.length === 1 ? "It keeps" : "They keep"} the saved line.`);
  w.linesAt = new Date(now).toISOString();
  if (w.source) w.source = w.source.replace(/^Lines: DraftKings via ESPN, [^.]*\./, `Lines: DraftKings via ESPN, ${fmtShort(now)}.`);
  await putWeek(w);
  if (moved.length) await addLog(ctx.by, "Refreshed lines", `Week ${w.week}: ${moved.join("; ")}`);
  return [
    `Checked ${plural(games.length, "game")}.`,
    moved.length ? `${plural(moved.length, "line")} moved: ${moved.slice(0, 4).join("; ")}${moved.length > 4 ? "; and more" : ""}.` : "No line moved.",
    totals ? `${plural(totals, "total")} moved.` : "",
    missing.length ? `${missing.length} had no ESPN line and kept the saved line.` : "",
  ].filter(Boolean).join(" ");
}
async function refreshJob(ctx) {
  const w = ctx.cfg.currentWeek && (await getWeek(ctx.cfg.currentWeek));
  const st = w && effectiveStatus(w, ctx.now);
  if (st === "draft") {
    if (!w.games.some((g) => g.espnId)) return idle(`Skipped: the Week ${w.week} draft had no ESPN games to refresh.`);
    return `Refreshed the Week ${w.week} lines. ${await refreshDraft(ctx, w)}`;
  }
  if (st === "open" || (w && ctDayKey(w.origDeadline || w.deadline) === nextSaturday(ctx.now).key)) return idle(`Skipped: Week ${w.week} was ${stWord(st)}, so its lines were final.`);
  const r = await previewJob(ctx);
  const say = `No draft yet, so this ran Build preview. ${r.idle ? r.msg : r}`;
  return r.idle ? idle(say) : say;
}

// ---------- CFP rebuild ----------
// Runs when the rankings job saves a new CFP list, and again just before picks open. Only an automatic
// draft built on AP for the coming Saturday is rebuilt. A draft with swaps is left alone with a flag.
async function cfpReslate(ctx, w) {
  if (!w || !w.auto || w.ranks !== "ap") return null;
  if (effectiveStatus(w, ctx.now) !== "draft") return null;
  const sat = nextSaturday(ctx.now);
  if (ctDayKey(w.origDeadline || w.deadline) !== sat.key) return null;
  const R = await getKv("rankings", null);
  if (!R || !R.cfp || !cfpFresh(R.cfp, sat, R.cfp.seenAt)) return null;
  if ((w.swaps || []).length) {
    addFlag(ctx.a, "slate", "warn", `The CFP rankings of ${R.cfp.asOf} are out. The Week ${w.week} draft was built on the AP poll and has your swaps, so it was not rebuilt. Rebuild from ESPN in This week uses the CFP ranks and drops the swaps.`, `cfpswaps:${w.id}:${R.cfp.stamp}`);
    return { msg: `The CFP rankings are out, but the Week ${w.week} draft has swaps, so it was not rebuilt.` };
  }
  try {
    const msg = await slateJob({ ...ctx, force: true, why: "cfp" });
    const nw = await getWeek(w.id);
    if (!nw || nw.ranks !== "cfp") return { msg: `Tried to rebuild the Week ${w.week} draft with the CFP rankings, but ESPN's rankings did not include them, so it stayed on AP.` };
    return { rebuilt: true, msg };
  } catch (e) {
    addFlag(ctx.a, "slate", "warn", `The CFP rankings of ${R.cfp.asOf} are out, but the Week ${w.week} draft could not be rebuilt with them (${e.message}). It stays on the AP poll. Rebuild from ESPN in This week tries again.`, `cfpfail:${w.id}:${R.cfp.stamp}`);
    return { msg: `The CFP rebuild of the Week ${w.week} draft failed, so it stayed on AP.` };
  }
}

// ---------- job: open picks ----------
function openAt(w) {
  const p = ct(Date.parse(w.origDeadline || w.deadline));
  const t = Date.UTC(p.y, p.m - 1, p.d - 3);
  const d = new Date(t);
  return ctToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 18, 0); // Wednesday 6 p.m. CT
}
async function openJob(ctx) {
  const cfg = ctx.cfg;
  let w = cfg.currentWeek && (await getWeek(cfg.currentWeek));
  const st = w && effectiveStatus(w, ctx.now);
  if (!w) return idle("Skipped: no slate was loaded.");
  if (st === "final") return idle(`Skipped: Week ${w.week} was final, and the next slate was not built yet.`);
  if (st !== "draft") return idle(`Skipped: Week ${w.week} was already ${stWord(st)}.`);
  if (ctx.now >= Date.parse(w.deadline)) throw new Error(`Week ${w.week} is still a draft and its deadline passed. Nobody could pick.`);
  // A CFP release the rankings job has not acted on yet gets one last chance before picks open.
  let cfpNote = "";
  const rs = await cfpReslate(ctx, w);
  if (rs) { cfpNote = ` ${rs.msg}`; if (rs.rebuilt) w = await getWeek(cfg.currentWeek); }
  if (!ctx.force && w.games.length < 10) throw new Error(`Week ${w.week} has only ${w.games.length} games, so it was not opened by itself. Swap or reload, then tap Open picks.`);
  // The last line pull. If ESPN fails, picks still open on the saved lines and a flag says so.
  clearJob(ctx.a, "refresh");
  let lines = "";
  try {
    const msg = w.games.some((g) => g.espnId) ? await refreshDraft(ctx, w) : "The slate had no ESPN games to refresh.";
    ctx.a.runs.refresh = { at: new Date().toISOString(), ok: true, msg: `Ran as part of Open picks for Week ${w.week}. ${msg}`, by: ctx.by };
    lines = ` ${msg}`;
  } catch (e) {
    console.error("refresh at open", e);
    ctx.a.runs.refresh = { at: new Date().toISOString(), ok: false, msg: `Failed as part of Open picks for Week ${w.week}: ${e.message}`, by: ctx.by };
    addFlag(ctx.a, "open", "warn", `The lines did not refresh when picks opened (${e.message}). Week ${w.week} opened on the saved lines. Check them, or move the week back to draft and tap Refresh lines.`);
    lines = " The line refresh failed, so the saved lines stayed.";
  }
  // Line moved tags: keep the first preview line on any game that moved since then.
  const pv = await getKv("preview", null);
  const was = pv && pv.id === w.id ? pv.first || Object.fromEntries(pv.games.map((g) => [g.id, g.homeLine])) : {};
  for (const g of w.games) {
    delete g.pvLine;
    if (was[g.id] != null && was[g.id] !== g.homeLine) g.pvLine = was[g.id];
  }
  w.status = "open";
  // The Computer's first inputs: the market is the league line at the open, so its "first" lean is the model alone.
  // The ATS runs add fresher market lines until the lock. A reopened week keeps its first set.
  const R = await getKv("rankings", null);
  const atOpen = Object.fromEntries(w.games.filter((g) => g.espnId).map((g) => [String(g.espnId), g.homeLine]));
  captureRobo(w, R && R.power, (id) => atOpen[id], ctx.now);
  await putWeek(w);
  await addLog(ctx.by, "Opened picks", `Week ${w.week}`);
  return `Opened Week ${w.week} picks.${cfpNote}${lines}`;
}

// ---------- job: scores and final ----------
// Scoreboard tab (item 48): a slim copy of ESPN's FBS day scoreboard from the same pull the scores job already makes.
// No extra ESPN call. Lines come from the ATS job's pregame saves (raw ESPN line, not the half-point rule), else ESPN's live odds.
// Saved only when something changed, so a quiet run writes nothing.
async function saveDayBoard(sb, key, now) {
  const st = (await getKv("atsAuto", null)) || {};
  const lines = st.lines || {}, totals = st.totals || {};
  const games = sb.games.filter((g) => !g.dead).map((g) => ({
    id: g.espnId, k: g.kickoff, s: g.state, c: g.completed, p: g.period, dc: g.displayClock, tx: g.statusText,
    a: { n: g.away.name, r: g.away.rank, sc: g.away.score }, h: { n: g.home.name, r: g.home.rank, sc: g.home.score },
    l: lines[g.espnId] != null ? lines[g.espnId] : g.rawLine, t: totals[g.espnId] != null ? totals[g.espnId] : g.total, ns: g.neutral,
  }));
  const old = await getKv("dayBoard", null);
  if (old && old.day === key && JSON.stringify(old.games) === JSON.stringify(games)) return;
  await setKv("dayBoard", { day: key, at: new Date(now).toISOString(), games });
}

// Which source the last scores run used, so a run that only worked through a backup does not end ESPN's rest.
let lastScoreSrc = null;
const slateKey = (x, y) => canon(x) + "|" + canon(y);
function slateHits(sb, w) {
  const have = new Set(sb.games.flatMap((g) => [slateKey(g.away.name, g.home.name), slateKey(g.home.name, g.away.name)]));
  return w.games.filter((g) => have.has(slateKey(g.away, g.home))).length;
}
// ESPN first. If ESPN fails, or is resting after a 403 or 429 (scheduled and page visit runs only;
// a button run always tries ESPN), try NCAA.com, then The Odds API. Throws only when all fail.
async function scoreBoard(day, w, ctx, errs) {
  if (!ctx.espnRest) {
    try { const sb = await espn.scoreboardForDate(day); sb.source = "espn"; return sb; }
    catch (e) { errs.push(`ESPN: ${e.message}`); }
  } else errs.push("ESPN: resting after a block");
  const extra = w.games.flatMap((g) => [g.away, g.home]);
  try {
    let sb = null;
    for (const wk of [w.week, w.week + 1, w.week - 1]) {
      sb = await backup.ncaaScoreboard(w.season, wk, extra);
      if (slateHits(sb, w)) return sb;
    }
    throw new Error("NCAA.com had none of this week's games.");
  } catch (e) { errs.push(`NCAA.com: ${e.message}`); }
  try {
    const st = (await getKv("oddsApi", null)) || {};
    // Finished games need the 2 credit call; ask for them only once a game could be over.
    const finals = w.games.some((g) => { const r = (w.results || {})[g.id]; return ctx.now - Date.parse(g.kickoff) > 2.5 * 3600e3 && !(r && (r.final || r.void)); });
    const sb = await backup.oddsScoreboard({ finals, remaining: st.remaining ?? null, extra });
    await setKv("oddsApi", { remaining: sb.remaining, at: new Date(ctx.now).toISOString() });
    if (!slateHits(sb, w)) throw new Error("it had none of this week's games.");
    return sb;
  } catch (e) { errs.push(`The Odds API: ${e.message}`); }
  throw new Error(`No score source worked. ${errs.join(" ")}`);
}

// Test backup scores (Commish, Setup and one-time tools): pulls each backup for the newest week with
// picks and reports what matched. Saves no scores. The Odds API call costs 1 credit (2 for a locked or final week).
// Poll check (Nov 28, Benton): would the CFP ranks have changed any past slate? For each final regular week
// it reruns the slate rule twice on the same games (the game log's Saturday games from 11 a.m. CT on, with
// their last pregame line), once with the AP poll and once with the CFP rankings saved with that week,
// and lists the games that differ. Same lines both times, so only the ranks make a difference. Calls no
// outside site and saves nothing.
export async function pollCheck(now = Date.now()) {
  const cfg = await getConfig();
  const weeks = (await allWeeks()).filter((w) => (!cfg.season || w.season === cfg.season) && effectiveStatus(w, now) === "final" && !w.confChamp).sort((x, y) => x.week - y.week);
  const snaps = Object.fromEntries((await q("select week_id, data from snapshots")).map((r) => [r.week_id, r.data]));
  const tg = await loadGameLog();
  const rows = [];
  let prevCfp = null;
  for (const w of weeks) {
    const snap = snaps[w.id], cfp = snap && snap.cfp, ap = snap && snap.ap;
    const fresh = cfp && cfp.teams && cfp.teams.length && cfp.stamp !== prevCfp;
    if (cfp && cfp.stamp) prevCfp = cfp.stamp;
    const row = { week: w.week, id: w.id, slateRanks: ((w.source || "").match(/Ranks: ([^.]*)\./) || [])[1] || "" };
    if (!snap) { rows.push({ ...row, note: "No rankings were saved with this week." }); continue; }
    if (!fresh) { rows.push({ ...row, note: "No new CFP rankings came out that week." }); continue; }
    if (!ap || !ap.teams) { rows.push({ ...row, note: "No AP poll was saved with this week." }); continue; }
    const p = ct(Date.parse(w.origDeadline || w.deadline));
    const key = dayKey(p), start = ctToUtc(p.y, p.m, p.d, 11, 0);
    const cands = Object.values(tg.games).filter((r) => r.d && ctDayKey(r.d) === key && Date.parse(r.d) >= start && r.l != null)
      .map((r) => ({ id: "e" + r.id, away: { name: r.a }, home: { name: r.h }, homeLine: espn.halfPoint(r.l, r.l < 0) }));
    const pick = (poll) => { const by = pollRanks(poll); return chooseGames(cands, (g, s) => by["n:" + canon(g[s].name)] || null).chosen; };
    const withAp = pick(ap), withCfp = pick(cfp);
    const apIds = new Set(withAp.map((g) => g.id)), cfIds = new Set(withCfp.map((g) => g.id)), real = new Set(w.games.map((g) => g.id));
    const nm = (g) => `${g.away.name} at ${g.home.name}`;
    rows.push({ ...row, apAsOf: ap.asOf, cfpAsOf: cfp.asOf, games: cands.length,
      in: withCfp.filter((g) => !apIds.has(g.id)).map(nm), out: withAp.filter((g) => !cfIds.has(g.id)).map(nm),
      apMatchesSlate: withAp.length === real.size && withAp.every((g) => real.has(g.id)) });
  }
  return { rows };
}

export async function testBackups(now = Date.now()) {
  const ws = (await allWeeks()).filter((w) => ["open", "locked", "final"].includes(effectiveStatus(w, now)) && (w.games || []).length)
    .sort((x, y) => Date.parse(y.deadline) - Date.parse(x.deadline));
  const w = ws[0];
  if (!w) return { ncaa: "No week with games to test against.", odds: "" };
  const extra = w.games.flatMap((g) => [g.away, g.home]);
  const sum = (src, sb) => {
    const hit = new Map(sb.games.flatMap((g) => [[slateKey(g.away.name, g.home.name), g], [slateKey(g.home.name, g.away.name), g]]));
    const found = w.games.map((g) => hit.get(slateKey(g.away, g.home))).filter(Boolean);
    const live = found.filter((g) => g.state === "in").length, fin = found.filter((g) => g.completed).length;
    const ex = found.find((g) => g.state !== "pre");
    const sample = ex ? ` Sample: ${ex.away.name} ${ex.away.score ?? "-"}, ${ex.home.name} ${ex.home.score ?? "-"} (${ex.statusText || ex.state}).` : "";
    return `${src}: worked. Matched ${found.length} of ${w.games.length} Week ${w.week} games (${live} live, ${fin} final), from ${sb.games.length} games in the feed.${sample}`;
  };
  let ncaa;
  try {
    let sb = null;
    for (const wk of [w.week, w.week + 1, w.week - 1]) { sb = await backup.ncaaScoreboard(w.season, wk, extra); if (slateHits(sb, w)) break; }
    ncaa = sum("NCAA.com", sb);
  } catch (e) { ncaa = `NCAA.com: failed. ${e.message}`; }
  let odds;
  try {
    const sb = await backup.oddsScoreboard({ finals: effectiveStatus(w, now) !== "open", extra });
    await setKv("oddsApi", { remaining: sb.remaining, at: new Date(now).toISOString() });
    odds = sum("The Odds API", sb) + (sb.remaining != null ? ` ${sb.remaining} credits left this month.` : "");
  } catch (e) { odds = `The Odds API: failed. ${e.message}`; }
  return { ncaa, odds, week: w.week };
}

async function scoresJob(ctx) {
  const { a, now } = ctx;
  lastScoreSrc = null;
  const targets = (await allWeeks()).filter((w) => effectiveStatus(w, now) === "locked");
  if (!targets.length) {
    const cur = ctx.cfg.currentWeek && (await getWeek(ctx.cfg.currentWeek));
    return idle(cur ? `Skipped: no locked week to score. Week ${cur.week} was ${stWord(effectiveStatus(cur, now))}.` : "Skipped: no week was loaded.");
  }
  const boards = {};
  const msgs = [];
  const errs = [];
  for (const w of targets) {
    const key = ctDayKey(w.origDeadline || w.deadline), keys = weekDays(w);
    for (const k of keys) boards[k] = boards[k] || (await scoreBoard(k, w, ctx, errs));
    // Conference Champion Week has Friday games too: one list from both days' boards.
    const sb = keys.length === 1 ? boards[key] : { ...boards[key], games: keys.flatMap((k) => boards[k].games).filter((g, i, arr) => arr.findIndex((x) => (x.espnId || x.away.name + x.home.name) === (g.espnId || g.away.name + g.home.name)) === i) };
    const fromEspn = sb.source === "espn";
    lastScoreSrc = lastScoreSrc === "espn" || fromEspn ? "espn" : sb.source;
    if (fromEspn) await saveDayBoard(sb, key, now);
    const byId = {}, byName = {};
    for (const g of sb.games) { byId[g.espnId] = g; byName[canon(g.away.name) + "|" + canon(g.home.name)] = g; }
    const results = { ...(w.results || {}) };
    let changed = 0, finals = 0, clockMoved = 0, inPlay = 0;
    const open = [], moved = [];
    for (const g of w.games) {
      const r = results[g.id];
      if (r && (r.src === "manual" || r.void)) { if (r.void || r.final) finals++; else open.push(gameName(g) + " (your score, not final)"); continue; }
      let ev = (g.espnId && byId[g.espnId]) || byName[canon(g.away) + "|" + canon(g.home)];
      if (!ev && !fromEspn) ev = byName[canon(g.home) + "|" + canon(g.away)];
      if (!ev && g.espnId && !ctx.espnRest) { try { ev = await espn.eventSummary(g.espnId); } catch { ev = null; } }
      if (!ev) { addFlag(a, "scores", "warn", `${backup.SOURCE_NAME[sb.source]} has no game for ${gameName(g)}. Enter its score by hand.`, `noev:${w.id}:${g.id}`); open.push(gameName(g)); continue; }
      // A moved kickoff (a delay, or a game pushed to Sunday) follows ESPN, so the kickoff order, the times
      // on the page, and the page visit window stay right. The game stays on the slate.
      const evK = Date.parse(ev.kickoff);
      if (fromEspn && Number.isFinite(evK) && evK !== Date.parse(g.kickoff) && !(r && r.final)) {
        g.kickoff = new Date(evK).toISOString();
        moved.push(`${gameName(g)} to ${new Date(evK).toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" })} CT`);
      }
      if (ev.dead) {
        addFlag(a, "scores", "warn", `${gameName(g)} shows ${ev.statusText || "postponed"} on ESPN. Set it to Void in Scores, or wait if it is rescheduled this weekend.`, `dead:${w.id}:${g.id}`);
        open.push(gameName(g));
        continue;
      }
      if (ev.state === "pre") { open.push(gameName(g)); continue; }
      // ESPN can list the teams the other way round from our slate.
      const flip = canon(ev.home.name) === canon(g.away) && canon(ev.away.name) === canon(g.home);
      const [as, hs] = flip ? [ev.home.score, ev.away.score] : [ev.away.score, ev.home.score];
      if (!Number.isInteger(as) || !Number.isInteger(hs)) { open.push(gameName(g)); continue; }
      const fin = ev.state === "post" && ev.completed;
      // Keep the quarter and clock from this pull so the picks page can show where each game stands.
      const next = { away: as, home: hs, final: fin, void: false, src: "auto", status: ev.statusText, period: ev.period, clock: ev.clock, dclock: ev.displayClock, at: new Date(now).toISOString(), ...(fromEspn ? {} : { via: sb.source }) };
      if (!r || r.away !== as || r.home !== hs || !!r.final !== fin) { results[g.id] = next; changed++; }
      else if (!fin && (r.status !== next.status || r.period !== next.period || r.clock !== next.clock)) { results[g.id] = next; clockMoved++; }
      if (fin) finals++; else { open.push(gameName(g)); inPlay++; }
    }
    // A clock-only change saves quietly. Only score changes go to the public log.
    const anyLive = Object.values(results).some((x) => x && !x.final && !x.void && x.src !== "manual" && x.at);
    if (changed || clockMoved || anyLive) { w.results = results; w.scoresAt = new Date(now).toISOString(); await putWeek(w); }
    else if (moved.length) await putWeek(w);
    if (moved.length) await addLog(ctx.by, "Game time changed", `Week ${w.week}: ${moved.join("; ")}`);
    if (changed) {
      await addLog(ctx.by, `Updated scores from ${backup.SOURCE_NAME[sb.source]}`, `Week ${w.week}: ${changed} game${changed === 1 ? "" : "s"} changed, ${finals} of ${w.games.length} final`);
    }
    if (finals === w.games.length && !w.holdFinal) {
      w.results = results;
      w.status = "final";
      await putWeek(w);
      await snapshotRankings(w.id);
      await addLog(ctx.by, "Marked week final", `Week ${w.week}: every game final or void`);
      msgs.push(`Marked Week ${w.week} final.`);
    } else if (finals === w.games.length) {
      msgs.push(`Week ${w.week}: every game was final, but you had reopened scoring, so Mark week final waited on you.`);
    } else {
      msgs.push(`Week ${w.week}: ${finals} of ${w.games.length} final, ${inPlay} live, ${changed ? plural(changed, "score") + " changed" : "no score changed"}.`);
      if (now > Date.parse(w.deadline) + 3 * 86400e3) addFlag(a, "scores", "warn", `Week ${w.week} is still not final: ${open.join(", ")}.`, `late:${w.id}`);
    }
  }
  if (lastScoreSrc && lastScoreSrc !== "espn") {
    const by = backup.SOURCE_NAME[lastScoreSrc];
    msgs.push(`Scores came from ${by}. ${errs.join(" ")}`);
    clearJob(a, "backup");
    addFlag(a, "backup", "warn", `ESPN did not give scores, so ${by} did (${errs.join(" ")}). Scores still update. ${lastScoreSrc === "odds" ? "The Odds API has no game clock, so live cover odds show without minutes left. " : ""}ESPN gets tried again on its own.`, "backup:used");
  } else if (lastScoreSrc === "espn") clearJob(a, "backup");
  return msgs.join(" ");
}

// ---------- job: rankings ----------
async function rankingsJob(ctx) {
  const R = (await getKv("rankings", null)) || {};
  const errs = [];
  const done = [], same = [];
  let cfpNew = false;
  try {
    const { ap, cfp } = await espn.fetchPolls();
    if (!R.ap || R.ap.stamp !== ap.stamp) { R.ap = ap; done.push(`AP poll of ${ap.asOf}`); } else same.push("AP");
    if (cfp) { if (!R.cfp || R.cfp.stamp !== cfp.stamp) { R.cfp = { ...cfp, seenAt: new Date(ctx.now).toISOString() }; cfpNew = true; done.push(`CFP rankings of ${cfp.asOf}`); } else same.push("CFP"); }
  } catch (e) { errs.push("AP and CFP: " + e.message); }
  try {
    const rp = await fetchRedditPoll();
    if (!R.reddit || R.reddit.stamp !== rp.stamp) {
      R.reddit = rp;
      done.push(`r/CFB poll ${rp.asOf}`);
    } else same.push("r/CFB");
  } catch (e) { errs.push("r/CFB poll: " + e.message); }
  try {
    const teams = await espn.fetchFpi(ctx.cfg.season, await getKv("teamIds", {}));
    const oldFpi = R.power && R.power.fpi;
    if (oldFpi && JSON.stringify(oldFpi.teams) === JSON.stringify(teams)) same.push("FPI");
    else {
      R.power = { ...(R.power || {}), fpi: { asOf: fmtShort(ctx.now), source: "ESPN FPI", teams } };
      done.push(`FPI for ${teams.length} teams`);
    }
  } catch (e) { errs.push("FPI: " + e.message); }
  try {
    // Conference standings (item 64): ESPN's tables, one call per rankings run, saved on their own.
    const S = await espn.fetchStandings();
    const old = await getKv("confStandings", null);
    if (old && JSON.stringify(old.confs) === JSON.stringify(S.confs)) same.push("conference standings");
    else {
      await setKv("confStandings", { at: new Date(ctx.now).toISOString(), asOf: fmtShort(ctx.now), source: "ESPN", confs: S.confs });
      done.push("conference standings");
    }
    if (S.noConf > 20) addFlag(ctx.a, "rankings", "warn", `ESPN's standings had no conference record for ${S.noConf} teams. Those show a dash. ESPN may have changed the feed.`, "stdnoconf");
  } catch (e) { errs.push("Conference standings: " + e.message); }
  // Rankings flags clear each run, so a name the site cannot match is flagged again every run.
  const unk = (R.reddit && R.reddit.unknown) || [];
  if (unk.length) addFlag(ctx.a, "rankings", "warn", `The r/CFB poll named teams the site does not know: ${unk.join(", ")}. They show as written.`, `rcfbname:${unk.join(",")}`);
  const quiet = (d) => d.startsWith("FPI") || d === "conference standings";
  if (done.some((d) => d !== "conference standings")) await setKv("rankings", R);
  if (done.length) {
    if (done.some((d) => !quiet(d))) await addLog(ctx.by, "Updated rankings", done.filter((d) => !quiet(d)).join(", "));
  }
  // A new CFP list rebuilds the coming week's AP draft with the CFP ranks.
  let cfpSay = "";
  if (cfpNew) { const rs = await cfpReslate(ctx, ctx.cfg.currentWeek && (await getWeek(ctx.cfg.currentWeek))); if (rs) cfpSay = rs.msg; }
  const sayDone = done.length ? `Updated ${done.join(", ")}.${cfpSay ? " " + cfpSay : ""}` : "";
  const saySame = same.length ? `No change: ${same.join(", ")}.` : "";
  if (errs.length) throw new Error([sayDone, saySame, errs.join(" ")].filter(Boolean).join(" "));
  return done.length ? [sayDone, saySame].filter(Boolean).join(" ") : idle(`Nothing new. ${saySame}`.trim());
}

// ---------- job: team ATS records ----------
// Starts from the loaded records and adds each finished FBS game with its closing line.
// Lines are saved before kickoff, because ESPN may drop odds from finished games.
const rec = (s) => String(s || "0-0-0").split("-").map((n) => Number(n) || 0);
const bump = (s, i) => { const r = rec(s); while (r.length < 3) r.push(0); r[i]++; return r.join("-"); };
async function atsJob(ctx) {
  const { a, now } = ctx;
  const R = await getKv("rankings", null);
  if (!R || !R.ats || !Array.isArray(R.ats.teams)) return idle("Skipped: no ATS records were loaded to update.");
  const st = await getKv("atsAuto", { since: null, lines: {}, applied: {} });
  st.totals = st.totals || {};
  st.first = st.first || {};
  if (!st.since) {
    // The loaded records run through their "as of" day. Count games after it.
    const base = Date.parse(R.ats.asOf) + 12 * 3600e3; // a date with no time parses as midnight UTC
    const p = ct(isNaN(base) ? now : base);
    st.since = new Date(ctToUtc(p.y, p.m, p.d, 23, 59)).toISOString();
  }
  const sb = espn.parseScoreboard(await espn.getJson(`${espn.SITE}/scoreboard?groups=80&limit=300`));
  await rememberTeamIds(sb.games);
  const rows = {};
  for (const t of R.ats.teams) rows[canon(t.team)] = t;
  let added = 0, saved = 0;
  const missing = [];
  const tg = await loadGameLog();
  const logged = logGames(tg, sb.games, sb.week, st);
  const apply = (id, away, home, as, hs, line) => {
    if (line == null || home == null || hs == null || as == null) { missing.push(`${away} at ${home}`); st.applied[id] = "no line"; return false; }
    const cover = hs - as + line; // above 0: home covered
    for (const [name, mine, won] of [[home, cover, hs > as], [away, -cover, as > hs]]) {
      const t = rows[canon(name)];
      if (!t) continue; // not an FBS team in our list
      t.su = bump(t.su, won ? 0 : 1).split("-").slice(0, 2).join("-");
      t.ats = bump(t.ats, mine > 0 ? 0 : mine < 0 ? 1 : 2);
    }
    st.applied[id] = 1;
    added++;
    return true;
  };
  for (const g of sb.games) {
    if (g.state === "pre" && g.total != null) st.totals[g.espnId] = g.total;
    if (Date.parse(g.kickoff) <= Date.parse(st.since)) continue;
    if (g.state === "pre" && g.rawLine != null) {
      if (st.lines[g.espnId] !== g.rawLine) saved++;
      st.lines[g.espnId] = g.rawLine;
      // The first line this job sees for each game, kept beside the last one and never changed (item 47),
      // so a later backtest can grade the market move on every FBS game, not just our 10.
      if (!st.first[g.espnId]) st.first[g.espnId] = { l: g.rawLine, t: g.total ?? null, at: new Date(now).toISOString() };
      continue;
    }
    if (st.applied[g.espnId] || g.dead) continue;
    if (!(g.state === "post" && g.completed)) continue;
    apply(g.espnId, g.away.name, g.home.name, g.away.score, g.home.score, st.lines[g.espnId] != null ? st.lines[g.espnId] : g.rawLine);
  }
  // Catch up from the game log: a late game that finished after ESPN rolled its scoreboard to the next week
  // never shows here as final. The Sunday game log recheck reads it by week, so add it from the log. No extra ESPN call.
  const caught = [];
  for (const r of Object.values(tg.games)) {
    if (st.applied[r.id] || Date.parse(r.d) <= Date.parse(st.since)) continue;
    if (apply(r.id, r.a, r.h, r.as, r.hs, st.lines[r.id] != null ? st.lines[r.id] : r.l)) caught.push(`${r.a} at ${r.h}`);
  }
  if (caught.length) await addLog(ctx.by, "Caught up team ATS records", `Added from the game log: ${caught.join(", ")}`);
  if (missing.length) addFlag(a, "ats", "warn", `No line found for ${missing.join(", ")}. Those games were left out of team ATS records.`, `atsmiss:${missing.join(",")}`);
  await setKv("atsAuto", st);
  // The Computer: while picks are open, save the market lines and ratings it picks from. Frozen at the lock.
  let robo = "";
  const cw = ctx.cfg.currentWeek && (await getWeek(ctx.cfg.currentWeek));
  if (cw && roboTakesInputs(cw, effectiveStatus(cw, now), now)) {
    const before = cw.robo && cw.robo.last ? JSON.stringify(cw.robo.last.g) : "";
    captureRobo(cw, R.power, (id) => st.lines[id], now);
    if (JSON.stringify(cw.robo.last.g) !== before) { await putWeek(cw); robo = ` Saved the Computer's market lines and ratings for Week ${cw.week}.`; }
  }
  if (logged) await saveGameLog(tg);
  if (added) {
    R.ats = { ...R.ats, asOf: fmtShort(now), source: "Covers through Oct 28, then ESPN (DraftKings closing lines)" };
    await setKv("rankings", R);
    await addLog(ctx.by, "Updated team ATS records", `${added} finished game${added === 1 ? "" : "s"} added`);
  }
  if (!added && !saved && !robo) return idle("Nothing new: no finished game to add and no line to save.");
  return `Added ${plural(added, "finished game")}. Saved ${plural(saved, "line")} before kickoff.${robo}`;
}

// ---------- job: team game log ----------
// Every finished FBS game with its scores, line, and total. The Power, ATS, and team card views in Teams read it.
// The first run fills weeks 1 to now. Later runs recheck the last two weeks each Sunday,
// in case an ATS run missed a late game.
const loadGameLog = () => getKv("teamGames", null).then((t) => ({ games: {}, weeksDone: [], backfilledAt: null, ...(t || {}) }));
const saveGameLog = (tg) => setKv("teamGames", { ...tg, updatedAt: new Date().toISOString() });
function logGames(tg, games, week, st = {}) {
  let n = 0;
  for (const g of games) {
    if (g.dead || g.state !== "post" || !g.completed) continue;
    if (!Number.isInteger(g.away.score) || !Number.isInteger(g.home.score)) continue;
    const old = tg.games[g.espnId];
    const lines = st.lines || {}, totals = st.totals || {};
    const row = {
      id: g.espnId, wk: week || (old && old.wk) || null, d: g.kickoff, a: g.away.name, h: g.home.name, as: g.away.score, hs: g.home.score, n: !!g.neutral,
      l: lines[g.espnId] != null ? lines[g.espnId] : g.rawLine != null ? g.rawLine : old ? old.l : null,
      t: totals[g.espnId] != null ? totals[g.espnId] : g.total != null ? g.total : old ? old.t : null,
    };
    if (!old || JSON.stringify(old) !== JSON.stringify(row)) { tg.games[g.espnId] = row; n++; }
  }
  return n;
}
async function gameLogJob(ctx) {
  const { a, now } = ctx;
  const tg = await loadGameLog();
  const st = await getKv("atsAuto", {});
  const cur = espn.parseScoreboard(await espn.getJson(`${espn.SITE}/scoreboard?groups=80&limit=300`));
  const season = ctx.cfg.season;
  if (!cur.week) { const n = {}; for (const g of cur.games) if (g.week) n[g.week] = (n[g.week] || 0) + 1; const k = Object.keys(n).sort((x, y) => n[y] - n[x])[0]; if (k) cur.week = +k; }
  if (!cur.seasonType) cur.seasonType = (cur.games.find((g) => g.seasonType) || {}).seasonType;
  const last = cur.seasonType === 2 && cur.week ? cur.week : 16;
  const full = !tg.backfilledAt || ctx.force;
  const weeks = [];
  for (let w = 1; w <= last; w++) {
    if (full ? ctx.force || !tg.weeksDone.includes(w) : w >= last - 1) weeks.push(w);
  }
  if (ctx.force) { tg.weeksDone = []; tg.lineTries = {}; tg.linesStopped = false; }
  const got = await limitAll(weeks, 4, (w) => espn.scoreboardForWeek(season, w));
  let n = 0;
  const failed = [];
  const allGames = [];
  weeks.forEach((w, i) => {
    if (!got[i].ok) { failed.push(w); return; }
    const sb = got[i].v;
    allGames.push(...sb.games);
    n += logGames(tg, sb.games, w, st);
    const settled = sb.games.length > 0 && sb.games.every((g) => g.dead || (g.state === "post" && g.completed));
    if (settled && !tg.weeksDone.includes(w)) tg.weeksDone.push(w);
  });
  if (allGames.length) await rememberTeamIds(allGames);
  if (!failed.length && full) tg.backfilledAt = new Date(now).toISOString();
  tg.checkedAt = new Date(now).toISOString();
  await saveGameLog(tg);
  const total = Object.keys(tg.games).length;
  if (failed.length === weeks.length && weeks.length) throw new Error(`ESPN did not answer for week${failed.length > 1 ? "s" : ""} ${failed.join(", ")}.`);
  if (failed.length) addFlag(a, "gamelog", "warn", `ESPN did not answer for week${failed.length > 1 ? "s" : ""} ${failed.join(", ")}. The next run tries again.`, `glmiss:${failed.join(",")}`);
  const noLine = Object.values(tg.games).filter((g) => g.l == null).length;
  const size = `The log had ${total} games${noLine ? `, ${noLine} with no line` : ""}.`;
  const gaps = failed.length ? ` ESPN did not answer for week${failed.length > 1 ? "s" : ""} ${failed.join(", ")}.` : "";
  return n ? `Added or changed ${plural(n, "game")}. ${size}${gaps}` : idle(`Nothing new. ${size}${gaps}`);
}

// ---------- job: old lines ----------
// Games logged without a line (ESPN drops odds from finished games) get one from ESPN's
// per-game odds feed. Up to 100 games a run, within 25 seconds, two tries per game.
// If a whole batch finds nothing, the feed likely keeps no old lines, so the job stops.
const needsLine = (tg) => Object.values(tg.games).filter((g) => (g.l == null || g.t == null) && ((tg.lineTries || {})[g.id] || 0) < 2);
async function linesJob(ctx) {
  const { a } = ctx;
  const tg = await loadGameLog();
  tg.lineTries = tg.lineTries || {};
  // A tap on a stopped job is a fresh try. On its own the schedule leaves it stopped.
  if (ctx.force || (tg.linesStopped && ctx.by !== "Automation")) { tg.linesStopped = false; for (const g of Object.values(tg.games)) if (g.l == null) delete tg.lineTries[g.id]; }
  const need = needsLine(tg).sort((x, y) => (x.d < y.d ? -1 : 1));
  if (!need.length) return idle("Nothing to fill: each logged game had its line, or ESPN had none after two tries.");
  const batch = need.slice(0, 100);
  const stopAt = Date.now() + 25e3;
  let found = 0, totals = 0, failed = 0, tried = 0;
  for (let i = 0; i < batch.length && Date.now() < stopAt; i += 8) {
    const chunk = batch.slice(i, i + 8);
    const got = await limitAll(chunk, 8, (g) => espn.closingOdds(g.id));
    chunk.forEach((g, k) => {
      tried++;
      tg.lineTries[g.id] = (tg.lineTries[g.id] || 0) + 1;
      if (!got[k].ok) { failed++; return; }
      const o = got[k].v;
      if (!o) return;
      if (g.t == null && o.total != null) { g.t = o.total; totals++; }
      if (g.l == null && o.line != null) { g.l = o.line; g.ls = "odds"; found++; }
    });
  }
  const gotLine = found > 0 || need.slice(0, tried).some((g) => g.l != null);
  if (!gotLine && tried >= 10) tg.linesStopped = true;
  await saveGameLog(tg);
  if (tg.linesStopped) throw new Error(`ESPN's odds feed gave no line for ${tried} games${failed ? ` (${failed} calls failed)` : ""}. It likely keeps no old lines, so this job stopped. Those games count for points only.`);
  if (failed) addFlag(a, "lines", "warn", `ESPN's odds feed did not answer for ${failed} game${failed === 1 ? "" : "s"}. The next run tries once more.`, `linesfail:${tg.checkedAt}:${failed}`);
  const left = needsLine(tg).length;
  return `Added ${plural(found, "line")} and ${plural(totals, "total")} from ${plural(tried, "game")}. ${left ? left + " left for the next runs." : "None left."}`;
}

// ---------- job: SP+ and VSiN (button only, never on the schedule) ----------
async function ratingsJob(ctx) {
  const cfg = ctx.cfg;
  const cur = cfg.currentWeek ? await getWeek(cfg.currentWeek) : null;
  // VSiN names its article for the week it projects: the coming week once the current one locks.
  const nextWeek = cur ? (["locked", "final"].includes(effectiveStatus(cur, ctx.now)) ? cur.week + 1 : cur.week) : 1;
  const saved = ((await getKv("rankings", null)) || {}).power || {};
  const r = await fetchRatings({ now: ctx.now, nextWeek, saved });
  const sys = Object.keys(r.updated);
  if (sys.length) {
    // Read again just before saving, so a rankings run in between is not lost.
    const R = (await getKv("rankings", null)) || {};
    R.power = { ...(R.power || {}) };
    for (const k of sys) R.power[k] = r.updated[k];
    await setKv("rankings", R);
    const nm = { sp: "SP+", vsin: "VSiN" };
    await addLog(ctx.by, "Updated ratings", sys.map((k) => `${nm[k]} as of ${r.updated[k].asOf} (${r.updated[k].teams.length} teams)`).join("; "));
  }
  const done = sys.map((k) => `${{ sp: "SP+", vsin: "VSiN" }[k]} as of ${r.updated[k].asOf}`);
  const msg = [done.length ? "Updated " + done.join(" and ") : "", ...r.notes].filter(Boolean).join(". ");
  if (r.errors.length) throw new Error((msg ? msg + ". " : "") + r.errors.join(" "));
  return sys.length ? msg + "." : idle(`Nothing new. ${msg || "No ratings were read"}.`);
}

// Bowl Pick 'em finals (item 3): one ESPN scoreboard call per bowl date with a game waiting on a final.
async function bowlsJob(ctx) {
  const r = await bowlScoresJob(espn.scoreboardForDate, ctx.now);
  for (const n of r.notes || []) addFlag(ctx.a, "bowls", "warn", n);
  if (r.idle) return idle(r.msg);
  await addLog("Automation", "Saved bowl finals", (r.got || []).join("; "));
  return r.msg;
}

const JOBS = { preview: previewJob, slate: slateJob, refresh: refreshJob, open: openJob, scores: scoresJob, rankings: rankingsJob, ats: atsJob, gamelog: gameLogJob, lines: linesJob, ratings: ratingsJob, bowls: bowlsJob };

// ---------- what runs on each scheduled tick ----------
export async function dueJobs(now, cfg, a) {
  const due = [];
  const p = ct(now);
  const sat = nextSaturday(now);
  const weeks = await allWeeks();
  const cur = cfg.currentWeek && weeks.find((w) => w.id === cfg.currentWeek);
  // Tuesday 1 p.m. through Friday: build the coming Saturday's slate if it is not loaded.
  const slateWindow = (p.dow === 2 && p.h >= 13) || p.dow === 3 || p.dow === 4 || p.dow === 5;
  if (slateWindow && a.slateSkip !== sat.key && !weeks.some((w) => ctDayKey(w.origDeadline || w.deadline) === sat.key)) due.push("slate");
  // Monday 9 a.m. to the Tuesday slate: post a preview, then repull its lines every 6 hours.
  const previewWindow = (p.dow === 1 && p.h >= 9) || (p.dow === 2 && p.h < 13);
  if (previewWindow && a.previewSkip !== sat.key && !weeks.some((w) => ctDayKey(w.origDeadline || w.deadline) === sat.key)) {
    const pv = await getKv("preview", null), r = a.runs.preview;
    const age = r ? now - Date.parse(r.at) : Infinity;
    if (age >= (pv && pv.key === sat.key && r.ok ? 6 : 1) * 3600e3) due.push("preview");
  }
  if (cur && effectiveStatus(cur, now) === "draft" && cfg.autoOpen !== false && !cur.holdOpen && now >= openAt(cur)) due.push("open");
  if (weeks.some((w) => effectiveStatus(w, now) === "locked")) due.push("scores");
  const last = a.runs.rankings;
  if (!last || now - Date.parse(last.at) >= (last.ok ? 6 : 1) * 3600e3) due.push("rankings");
  due.push("ats"); // every run, so each game's line is saved before kickoff
  // Game log: fill weeks 1 to now once, then recheck the last two weeks each Sunday after 9 a.m.
  const tg = await getKv("teamGames", null);
  const checked = tg && tg.checkedAt ? Date.parse(tg.checkedAt) : 0;
  if (!tg || !tg.backfilledAt) { if (now - checked >= 3600e3) due.push("gamelog"); }
  else if (p.dow === 0 && p.h >= 9 && now - checked >= 20 * 3600e3) due.push("gamelog");
  if (tg && tg.backfilledAt && !tg.linesStopped && needsLine({ lineTries: {}, ...tg }).length) due.push("lines");
  // Bowl Pick 'em: only while a bowl is waiting on its final.
  try { const bc = await bowlCfg(); if (!bc.off && Object.keys(bowlsDue(bc, now)).length) due.push("bowls"); } catch (e) { console.error("bowls due", e); }
  return due;
}

async function runJobs(list, ctx) {
  const out = {};
  for (const job of list) {
    ctx.cfg = await getConfig();
    // Scores, opening and rankings recheck everything each run, so their old flags go.
    // Slate warnings stay until the slate is rebuilt. ATS warnings stay until dismissed.
    if (["preview", "refresh", "scores", "open", "rankings", "gamelog", "lines", "ratings", "bowls"].includes(job)) clearJob(ctx.a, job);
    else ctx.a.flags = ctx.a.flags.filter((f) => f.key !== `${job}:failed`);
    try {
      const r = await JOBS[job](ctx);
      const nothing = !!(r && r.idle), msg = nothing ? r.msg : r;
      ctx.a.runs[job] = { at: new Date().toISOString(), ok: true, idle: nothing, msg, by: ctx.by };
      out[job] = { ok: true, idle: nothing, msg };
    } catch (e) {
      console.error(job, e);
      const msg = e.message || String(e);
      ctx.a.runs[job] = { at: new Date().toISOString(), ok: false, msg, by: ctx.by };
      addFlag(ctx.a, job, "error", `${LABEL[job]} failed: ${msg} ${FALLBACK[job]}`, `${job}:failed`);
      out[job] = { ok: false, msg };
    }
  }
  return out;
}

// The scheduled run. GitHub Actions and Vercel's daily cron call it. GitHub can run hours apart.
export async function tick({ now = Date.now(), source = "schedule" } = {}) {
  if (!(await takeLock())) return { skipped: "Another run is in progress." };
  try {
    const a = await loadAuto();
    a.lastTick = new Date(now).toISOString();
    a.lastSource = source;
    const cfg = await getConfig();
    if (cfg.autoPaused) { await saveAuto(a); return { paused: true }; }
    const rest = await espnResting(now);
    const due = rest ? restFilter(await dueJobs(now, cfg, a)) : await dueJobs(now, cfg, a);
    espn.takeBlocked();
    lastScoreSrc = null;
    const ran = await runJobs(due, { now, by: "Automation", a, cfg, force: false, espnRest: rest });
    const hit = espn.takeBlocked();
    if (hit) await liveStrike(a, hit, now);
    else if (espnWorked(ran)) await liveClear(a);
    await saveAuto(a);
    return { ran };
  } finally {
    await freeLock();
  }
}

// A "run now" button in the Commissioner view. It runs even while automation is paused.
export async function runJob(job, { by = "Commissioner", force = false, now = Date.now() } = {}) {
  if (!(await takeLock())) return { ran: { [job]: { ok: false, busy: true, msg: "Another run was in progress, so this did not run. Try again in a minute." } } };
  try {
    const a = await loadAuto();
    if (job === "slate") delete a.slateSkip;
    if (job === "preview" || job === "refresh") delete a.previewSkip;
    espn.takeBlocked();
    lastScoreSrc = null;
    const ran = await runJobs([job], { now, by, a, cfg: await getConfig(), force });
    const hit = espn.takeBlocked();
    if (hit) await liveStrike(a, hit, now);
    else if (espnWorked(ran)) await liveClear(a);
    await saveAuto(a);
    return { ran };
  } finally {
    await freeLock();
  }
}

export async function dismissFlag(key) {
  const a = await loadAuto();
  a.flags = a.flags.filter((f) => f.key !== key);
  if (key && !key.endsWith(":failed")) a.dismissed.push(key);
  await saveAuto(a);
}

// What the Commissioner view shows. Adds a flag when the schedule itself stops running.
export async function autoView(now, cfg) {
  const a = await loadAuto();
  const flags = [...a.flags];
  if (!process.env.CRON_SECRET) flags.unshift({ key: "nosecret", job: "setup", level: "error", msg: "CRON_SECRET is not set in Vercel, so the schedule cannot run. Add it in Vercel and in GitHub, then redeploy. Until then, use the buttons here.", fixed: true });
  else if (!a.lastTick) flags.unshift({ key: "never", job: "setup", level: "warn", msg: "The schedule has not run yet. GitHub Actions is set for twice an hour, but its runs can come hours apart. If this stays for more than a day, open the repo's Actions tab and check Hourly automation.", fixed: true });
  else if (!cfg.autoPaused && now - Date.parse(a.lastTick) > STALE_MS) flags.unshift({ key: "stale", job: "setup", level: "warn", msg: `The schedule last ran ${new Date(a.lastTick).toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" })}. Open the repo's Actions tab, check Hourly automation, and tap Enable workflow if GitHub turned it off. Until then, use the buttons here.`, fixed: true });
  const seen = await getKv("liveRun", null);
  const live = { ...liveCfg(cfg), today: seen && seen.day === dayKey(ct(now)) ? seen.count : 0, at: seen ? seen.at : null };
  return { lastTick: a.lastTick, lastSource: a.lastSource || null, runs: a.runs, flags, autoOpen: cfg.autoOpen !== false, paused: !!cfg.autoPaused, labels: LABEL, live };
}

// ---------- page visits run overdue work ----------
// GitHub's schedule can run hours apart. While the switch is on, a logged in page's poll runs
// overdue scores or the Wednesday open. It starts off. One attempt per gap at most, saved before
// any ESPN call and behind the database lock, so traffic cannot multiply calls. No retries.
export const LIVE_LIMITS = { gapMin: 5, gapMax: 60, capMax: 160 };
export function liveCfg(cfg) {
  return { on: false, gap: 10, cap: 80, ...(cfg.liveRun || {}) };
}
const LIVE_WINDOW = 12 * 3600e3; // a postponed game must not keep calling ESPN for days

// Reads only what the state already loaded, so a quiet poll costs no extra calls.
export function liveDue(weeks, cfg, now) {
  const due = [];
  const cur = cfg.currentWeek && weeks.find((w) => w.id === cfg.currentWeek);
  if (cur && effectiveStatus(cur, now) === "draft" && cfg.autoOpen !== false && !cur.holdOpen && now >= openAt(cur) && now < Date.parse(cur.deadline)) due.push("open");
  const liveGame = (w) => (w.games || []).some((g) => {
    const r = (w.results || {})[g.id], k = Date.parse(g.kickoff);
    return k <= now && now - k < LIVE_WINDOW && !(r && (r.final || r.void));
  });
  if (weeks.some((w) => effectiveStatus(w, now) === "locked" && liveGame(w))) due.push("scores");
  return due;
}

// True if it ran, so the caller reloads what changed.
export async function liveRun(weeks, cfg, now = Date.now()) {
  const L = liveCfg(cfg);
  if (!L.on || cfg.autoPaused) return false;
  const due = liveDue(weeks, cfg, now);
  if (!due.length) return false;
  const day = dayKey(ct(now));
  // During ESPN's rest, page visits still run scores (through the backups) and the Wednesday open.
  const tooSoon = (s) => (s && now - Date.parse(s.at) < L.gap * 60e3) || (s && s.day === day && s.count >= L.cap) || (s && s.coolUntil && now < Date.parse(s.coolUntil) && !restFilter(due).length);
  if (tooSoon(await getKv("liveRun", null))) return false; // the usual answer, with no lock taken
  if (!(await takeLock())) return false;
  try {
    const s = await getKv("liveRun", null);
    if (tooSoon(s)) return false;
    const count = (s && s.day === day ? s.count : 0) + 1;
    await setKv("liveRun", { ...(s || {}), day, count, at: new Date(now).toISOString() });
    const rest = !!(s && s.coolUntil && now < Date.parse(s.coolUntil));
    espn.takeBlocked();
    lastScoreSrc = null;
    const a = await loadAuto();
    const ran = await runJobs(rest ? restFilter(due) : due, { now, by: "Automation", a, cfg, force: false, espnRest: rest });
    const hit = espn.takeBlocked();
    if (hit) await liveStrike(a, hit, now);
    else if (espnWorked(ran)) await liveClear(a);
    if (!hit && count >= L.cap) {
      addFlag(a, "live", "warn", `Page visits reached today's cap of ${L.cap} runs, so they stopped until tomorrow. The GitHub schedule still runs.`, `live:cap:${day}`);
    }
    await saveAuto(a);
    return true;
  } finally {
    await freeLock();
  }
}

// A 403 or 429 pauses page visit runs for a while instead of turning the switch off (Nov 21, 1.57.2:
// the old shutoff left scores stale on a Saturday after a short block). The pause starts at 60 minutes
// and doubles on each block in a row, up to 4 hours. Any run where ESPN answers, scheduled or page
// visit, ends the pause. The switch stays as Benton set it.
export const LIVE_COOL = { firstMin: 60, maxMin: 240 };
const ESPN_JOBS = new Set(["bowls", "scores", "rankings", "ats", "slate", "preview", "refresh", "open", "gamelog", "lines"]);
export function espnWorked(ran) {
  return Object.entries(ran || {}).some(([job, r]) => ESPN_JOBS.has(job) && r && r.ok && !r.idle && (job !== "scores" || lastScoreSrc === "espn"));
}
// ESPN rests while a pause from a block is on. Scheduled and page visit runs then skip ESPN jobs,
// except scores (which use the backups) and open (which opens on saved lines if ESPN fails).
async function espnResting(now) {
  const s = await getKv("liveRun", null);
  return !!(s && s.coolUntil && now < Date.parse(s.coolUntil));
}
const restFilter = (due) => due.filter((j) => j === "scores" || j === "open" || !ESPN_JOBS.has(j));
export function coolMinutes(strikes) {
  return Math.min(LIVE_COOL.firstMin * 2 ** Math.max(0, strikes - 1), LIVE_COOL.maxMin);
}
async function liveStrike(a, hit, now) {
  const s = (await getKv("liveRun", null)) || {};
  const strikes = (s.strikes || 0) + 1;
  const mins = coolMinutes(strikes);
  const until = new Date(now + mins * 60e3);
  await setKv("liveRun", { ...s, strikes, coolUntil: until.toISOString() });
  const t = (d) => d.toLocaleString("en-US", { timeZone: TZ, weekday: "short", hour: "numeric", minute: "2-digit" });
  clearJob(a, "live");
  addFlag(a, "live", "warn", `ESPN answered ${hit} at ${t(new Date(now))}. ESPN rests until ${t(until)}, then the app tries it again by itself. Each block in a row doubles the rest, up to 4 hours. Meanwhile scores come from the backups (NCAA.com, then The Odds API), page visits keep running scores, and Pull scores now tries ESPN first.`, "live:cool");
}
async function liveClear(a) {
  const s = await getKv("liveRun", null);
  if (!s || !(s.strikes || s.coolUntil)) return;
  const { strikes, coolUntil, ...rest } = s;
  await setKv("liveRun", rest);
  clearJob(a, "live");
}

// Turning the switch back on clears the block flag and any pause.
export async function clearLiveFlags() {
  const a = await loadAuto();
  await liveClear(a);
  clearJob(a, "live");
  await saveAuto(a);
}
