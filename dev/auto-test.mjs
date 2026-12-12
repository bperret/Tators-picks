// Automation test: runs a full week on an in-memory database with saved ESPN-shaped responses.
// Run: node dev/auto-test.mjs
import { PGlite } from "@electric-sql/pglite";
import { setTestDb, setKv, getKv, q } from "../lib/db.js";
import { setFetcher, SITE, CORE, FITT, halfPoint, STANDINGS, parseStandings } from "../lib/espn.js";
import { tick, runJob, autoView, chooseGames, dueJobs, liveDue, coolMinutes, testBackups, withJobLock, cfpFresh, pollCheck } from "../lib/auto.js";
import { getConfig, getWeek, putWeek, teamGamesView, survivorClosed, survivorRunOf, survivorCheck, RUNS_2026, confMap, confOf, closingLines, buildState } from "../lib/league.js";
import seed from "../data/rankings-seed.js";
import { setBackupFetcher, NCAA_BASE, ODDS_BASE, teamOf as backupTeam, expand } from "../lib/backup.js";
import { redditPage, pastedTable } from "./reddit-fixture.mjs";
import { parseRedditText } from "../lib/polls.js";
import { espnSpPage, vsinPage, vsinHub } from "./ratings-fixture.mjs";
import { SP_URL, VSIN_HUB, teamOf } from "../lib/ratings.js";
import { BW_GAMES, cleanBowls, bowlScore, bowlChampions, bwTieId, bwBot, bowlsDue, bowlScoresJob, bowlCfg } from "../lib/bowls.js";

process.env.AW_NO_FILL = "1"; // Award Watch tests start with no winners (lib/awards.js AW_RES_FILL).
const pg = new PGlite();
setTestDb(async (t, p) => (await pg.query(t, p)).rows);
process.env.CRON_SECRET = "test-secret-test-secret";

const results = [];
const check = (name, ok, extra = "") => { results.push([ok ? "PASS" : "FAIL", name, extra]); if (!ok) process.exitCode = 1; };
const CT = (iso) => Date.parse(iso); // times below are written with their UTC offset

// ---------- a fake ESPN ----------
// Saturday Nov 7, 2026 is after daylight saving ends, so Central time is UTC-6.
const T = (id, location, abbr) => ({ id: String(id), location, abbreviation: abbr, displayName: location });
const teams = {
  1: T(1, "Miami", "MIA"), 2: T(2, "Ohio State", "OSU"), 3: T(3, "Georgia", "UGA"), 4: T(4, "Indiana", "IU"), 5: T(5, "Notre Dame", "ND"),
  6: T(6, "Utah", "UTAH"), 7: T(7, "UCLA", "UCLA"), 8: T(8, "BYU", "BYU"), 9: T(9, "Kentucky", "UK"), 10: T(10, "Alabama", "ALA"),
  11: T(11, "Texas", "TEX"), 12: T(12, "Ole Miss", "MISS"), 13: T(13, "Texas Tech", "TTU"), 14: T(14, "Wake Forest", "WAKE"), 15: T(15, "LSU", "LSU"),
  16: T(16, "Tennessee", "TENN"), 17: T(17, "Florida", "FLA"), 18: T(18, "Houston", "HOU"), 19: T(19, "SMU", "SMU"), 20: T(20, "Oregon", "ORE"),
  31: T(31, "Purdue", "PUR"), 32: T(32, "Rutgers", "RUTG"), 33: T(33, "Kansas", "KU"), 34: T(34, "Duke", "DUKE"), 35: T(35, "Rice", "RICE"),
  36: T(36, "Navy", "NAVY"), 37: T(37, "Army", "ARMY"), 38: T(38, "Baylor", "BAY"), 39: T(39, "San José State", "SJSU"), 40: T(40, "Hawai'i", "HAW"),
};
const rankOf = (id) => (id <= 20 ? id : 99);
// [eventId, awayId, homeId, kickoff, home line string, home favored]
const slateGames = [
  [101, 17, 3, "2026-11-07T14:30:00-06:00", "-7", true],     // UF at UGA, ranked v ranked, whole line
  [102, 15, 10, "2026-11-07T18:30:00-06:00", "+2.5", false],  // LSU at BAMA, ranked v ranked
  [103, 31, 1, "2026-11-07T11:00:00-06:00", "-21.5", true],   // MIA home, best rank
  [104, 2, 32, "2026-11-07T14:30:00-06:00", "+17.5", false],  // tOSU
  [105, 33, 4, "2026-11-07T11:00:00-06:00", "-14.5", true],   // IU
  [106, 5, 36, "2026-11-07T14:30:00-06:00", "+24.5", false],  // ND
  [107, 6, 34, "2026-11-07T18:00:00-06:00", "PK", true],      // Utah, pick'em, Duke favored
  [108, 38, 13, "2026-11-07T15:00:00-06:00", "-3", true],     // TTU, tight
  [109, 14, 35, "2026-11-07T11:00:00-06:00", "+1.5", false],  // Wake, tightest
  [110, 37, 19, "2026-11-07T19:00:00-06:00", "-4.5", true],   // SMU
  [111, 39, 20, "2026-11-07T21:30:00-06:00", "-5.5", true],   // Oregon
  [112, 18, 40, "2026-11-07T23:00:00-06:00", "+6.5", false],  // Houston at Hawaii
  [113, 9, 16, "2026-11-07T10:00:00-06:00", "-1.5", true],    // 10 a.m. kickoff: left out
  [114, 12, 11, "2026-11-06T19:00:00-06:00", "-2.5", true],   // Friday: left out
  [115, 7, 8, "2026-11-07T15:00:00-06:00", null, false],      // no line yet: left out and flagged
];
let live = {}; // eventId -> {state, completed, name, away, home}
let evWeek = 11; const evNotes = {}; // Conference Champion Week test: ESPN's week number and game notes
let failScoreboard = false;
let blockStatus = null;
function event([id, a, h, date, line, homeFav]) {
  const s = live[id] || { state: "pre", completed: false, name: "STATUS_SCHEDULED", away: 0, home: 0 };
  const comp = (tid, ha) => ({ homeAway: ha, team: teams[tid], curatedRank: { current: rankOf(tid) }, score: String(ha === "home" ? s.home : s.away) });
  const odds = line == null ? [] : [{ details: "x", spread: parseFloat(line) || 0, homeTeamOdds: { favorite: homeFav }, awayTeamOdds: { favorite: !homeFav }, pointSpread: { home: { close: { line } }, away: { close: { line: "x" } } } }];
  return { id: String(id), date: new Date(date).toISOString().replace(":00.000Z", "Z"), shortName: "G" + id, week: { number: evWeek },
    competitions: [{ id: String(id), neutralSite: id === 101, competitors: [comp(h, "home"), comp(a, "away")], odds, ...(evNotes[id] ? { notes: [{ type: "event", headline: evNotes[id] }] } : {}),
      status: { clock: s.state === "in" ? (s.clock ?? 252) : 0, displayClock: s.state === "in" ? (s.dclock || "4:12") : "0:00", period: s.state === "in" ? (s.period || 3) : s.state === "post" ? 4 : 0,
        type: { name: s.name, state: s.state, completed: s.completed, shortDetail: s.state === "post" ? "Final" : s.state === "in" ? "4:12 - 3rd" : "Sat" } } }] };
}
// ESPN's date lookup can leave the week and season off the top (seen Nov 2). Each game still has them.
const board = () => ({ events: slateGames.map((g) => ({ ...event(g), season: { year: 2026, type: 2 } })) });
// Earlier weeks for the game log backfill: [eventId, awayId, homeId, kickoff, home line, away score, home score, total]
const pastGames = {
  9: [[901, 17, 3, "2026-10-31T14:30:00-05:00", -6.5, 20, 30, 50.5], [902, 15, 10, "2026-10-31T18:30:00-05:00", 3, 28, 24, null],
    [903, 9, 16, "2026-10-31T11:00:00-05:00", null, 24, 20, null], [904, 12, 11, "2026-10-31T14:30:00-05:00", null, 21, 27, null]],
  10: [[1001, 3, 15, "2026-11-01T14:30:00-06:00", 2.5, 17, 21, 45]],
};
let failWeek = null;
let redditHtml = redditPage(9);
let spPage = espnSpPage(), vsPage = vsinPage(), vsHub = vsinHub(12), vsWeekUrl = null;
function pastEvent([id, a, h, date, line, as, hs, total]) {
  const comp = (tid, ha) => ({ homeAway: ha, team: teams[tid], curatedRank: { current: rankOf(tid) }, score: String(ha === "home" ? hs : as) });
  const odds = line == null ? [] : [{ spread: line, overUnder: total ?? undefined, homeTeamOdds: { favorite: line < 0 } }];
  return { id: String(id), date: new Date(date).toISOString(), shortName: "P" + id, competitions: [{ id: String(id), neutralSite: false, competitors: [comp(h, "home"), comp(a, "away")], odds,
    status: { type: { name: "STATUS_FINAL", state: "post", completed: true, shortDetail: "Final" } } }] };
}
const polls = { rankings: [{ name: "AP Top 25", shortName: "AP Poll", type: "ap", date: "2026-11-01T18:00Z",
  ranks: Object.values(teams).filter((t) => rankOf(+t.id) < 99).map((t) => ({ current: +t.id, previous: +t.id === 1 ? 2 : +t.id === 2 ? 1 : +t.id, points: 1600 - +t.id * 50, recordSummary: "7-1", team: t })),
  others: [{ team: teams[31], points: 12 }] }] };
const fitt = { teams: Object.values(teams).map((t, i) => ({ team: { id: t.id, nickname: t.location }, categories: [{ totals: [String(25 - i * 0.7)] }] })) };

// ESPN-shaped FBS standings: 9 conferences of 12. The Big 12 comes out of order on purpose, with a tie group.
let standingsBad = false;
const stEntry = (name, cw, cl, ow, ol) => ({ team: { location: name, displayName: name },
  stats: [{ name: "overall", type: "total", summary: `${ow}-${ol}` }, { name: "vs. Conf.", type: "vsconf", summary: `${cw}-${cl}` },
    { name: "pointsFor", type: "pointsfor", value: ow * 30 }, { name: "pointsAgainst", type: "pointsagainst", value: ol * 20 },
    { name: "Home", type: "home", summary: `${Math.ceil(ow / 2)}-0` }, { name: "Road", type: "road", summary: `${Math.floor(ow / 2)}-${ol}` }, { name: "streak", type: "streak", displayValue: "W2" }] });
const standingsFeed = () => ({ children: [
  { name: "Big 12 Conference", abbreviation: "Big 12", standings: { entries: [
    stEntry("Kansas State", 1, 6, 4, 6), stEntry("Texas Tech", 6, 1, 9, 1), stEntry("Houston", 4, 3, 7, 3), stEntry("Baylor", 4, 3, 6, 4), stEntry("Utah", 7, 0, 10, 0),
    stEntry("Arizona", 4, 3, 7, 3), stEntry("BYU", 5, 2, 8, 2), stEntry("Arizona State", 4, 3, 6, 4), stEntry("UCF", 3, 4, 5, 5), stEntry("TCU", 3, 4, 5, 5), stEntry("Kansas", 2, 5, 4, 6), stEntry("Colorado", 2, 5, 4, 6)] } },
  ...Array.from({ length: 8 }, (_, c) => ({ name: `Conference ${c + 1}`, abbreviation: `C${c + 1}`, standings: { entries: Array.from({ length: 12 }, (_, i) => stEntry(`School ${c}-${i}`, 6 - (i % 7), i % 7, 9 - (i % 9), i % 9)) } })),
] });

// ---------- fake backup score sources (Nov 21, 1.58) ----------
let espnBoardCalls = 0;
let ncaaFeed = null; // (url) => games list, or null for a 503
let oddsFeed = null, oddsLeft = 480;
const backupUrls = [];
setBackupFetcher(async (url) => {
  backupUrls.push(url);
  if (url.startsWith(NCAA_BASE)) { const g = ncaaFeed && ncaaFeed(url); return g ? { status: 200, json: { games: g } } : { status: 503, json: null }; }
  if (url.startsWith(ODDS_BASE)) return oddsFeed ? { status: 200, json: oddsFeed, headers: { remaining: String(oddsLeft) } } : { status: 503, json: null };
  return { status: 404, json: null };
});
const ng = (away, home, as, hs, state, per, clock, kick) => ({ game: { away: { names: { short: away }, score: as }, home: { names: { short: home }, score: hs }, gameState: state, currentPeriod: per, contestClock: clock, startTimeEpoch: String(Math.floor(Date.parse(kick) / 1000)) } });

setFetcher(async (url) => {
  if (url === STANDINGS) { if (standingsBad) return { children: [] }; return standingsFeed(); }
  if (url.startsWith(SITE + "/scoreboard")) {
    espnBoardCalls++;
    if (blockStatus) throw Object.assign(new Error(`ESPN answered ${blockStatus} for /scoreboard.`), { status: blockStatus });
    if (failScoreboard) throw new Error("ESPN answered 503 for /scoreboard.");
    const wk = (url.match(/[&?]week=(\d+)/) || [])[1];
    if (wk && +wk === failWeek) throw new Error("ESPN answered 503 for /scoreboard.");
    if (wk && +wk !== 11) return { season: { year: 2026, type: 2 }, week: { number: +wk }, events: (pastGames[wk] || []).map(pastEvent) };
    // Only the date lookup leaves the week off.
    return /dates=\d{8}/.test(url) ? board() : { ...board(), season: { year: 2026, type: 2 }, week: { number: 11 } };
  }
  if (url.startsWith(SITE + "/rankings")) return polls;
  if (url.startsWith("https://poll.redditcfb.com/")) { if (redditHtml == null) throw new Error("poll.redditcfb.com answered 503."); return redditHtml; }
  if (url.startsWith(FITT)) return fitt;
  if (url === SP_URL) { if (spPage == null) throw new Error("www.espn.com answered 503."); return spPage.html; }
  if (url === VSIN_HUB) return vsHub;
  if (url.startsWith("https://vsin.com/college-football/week-")) { if (vsWeekUrl && url.includes(vsWeekUrl)) return vsPage.html; throw new Error("vsin.com answered 404."); }
  // ESPN's per-game odds feed, for games logged without a line.
  const od = url.match(/events\/(\d+)\/competitions\/\d+\/odds(?:\/(\d+))?$/);
  if (od) {
    if (od[1] === "903" && !od[2]) return { items: [{ $ref: `http://x/events/903/competitions/903/odds/58` }] };
    if (od[1] === "903") return { provider: { name: "ESPN BET" }, spread: 3.5, overUnder: 47.5, homeTeamOdds: { favorite: false }, awayTeamOdds: { favorite: true } };
    if (od[1] === "904") return { items: [{ provider: { name: "Caesars" }, spread: -9, overUnder: 40 }, { provider: { name: "DraftKings" }, pointSpread: { home: { close: { line: "-2.5" } } }, total: { over: { close: { line: "o44.5" } } } }] };
    return { items: [] };
  }
  const m = url.match(/events\/(\d+)\/competitions\/\d+\/powerindex(?:\/(\d+))?/);
  if (m) {
    const g = slateGames.find((x) => x[0] === +m[1]);
    if (!m[2]) return { items: [{ $ref: `http://x/events/${m[1]}/competitions/${m[1]}/powerindex/${g[2]}` }, { $ref: `http://x/events/${m[1]}/competitions/${m[1]}/powerindex/${g[1]}` }] };
    const tid = +m[2];
    const homeDiff = rankOf(g[1]) - rankOf(g[2]); // better ranked team projected to win by the rank gap
    return { team: { $ref: `http://x/teams/${tid}` }, stats: [{ name: "teampredptdiff", value: tid === g[2] ? homeDiff : -homeDiff }] };
  }
  if (url.startsWith(SITE + "/summary")) throw new Error("not in fixture");
  throw new Error("unexpected URL " + url);
});

try {
  const endCfg = { survivorStart: "2026-w10", survivorEnd: "2026-11-29T06:00:00Z" };
  check("server: with no runs saved, one team run lasts to survivorEnd", !survivorClosed({ id: "2026-w14", deadline: "2026-11-28T16:15:00Z" }, endCfg) && survivorClosed({ id: "2026-w15", deadline: "2026-12-04T23:00:00Z" }, endCfg));
  const runCfg = { survivorStart: "2026-w10", survivorRuns: RUNS_2026 };
  const runOf = (id, d) => (survivorRunOf({ id, deadline: d }, runCfg) || { n: 0 }).n;
  check("server: 2026 runs: Nov 14 is Run 1; Nov 21, Nov 28, and Conference Champion Week are Run 2; bowls are closed",
    runOf("2026-w12", "2026-11-14T16:15:00Z") === 1 && runOf("2026-w13", "2026-11-21T16:15:00Z") === 2 && runOf("2026-w14", "2026-11-28T16:15:00Z") === 2 && runOf("2026-w15", "2026-12-05T00:00:00Z") === 2 && runOf("2026-w16", "2026-12-15T23:00:00Z") === 0);
  check("server: Run 1 is the no-repeat rule and Run 2 is the conference lock", RUNS_2026[0].rule === "team" && RUNS_2026[1].rule === "conf");
  check("server: a week before survivorStart has no run", runOf("2026-w09", "2026-11-14T16:15:00Z") === 0);
  { const m = confMap({ ats: { teams: [{ team: "Georgia", conf: "SEC" }, { team: "Notre Dame", conf: "Independent" }, { team: "UConn", conf: "FBS Independents" }] } });
    check("server: conference groups: SEC by name, all independents as one, an unknown team on its own", confOf("Georgia", m) === "SEC" && confOf("Notre Dame", m) === "Independents" && confOf("UConn", m) === "Independents" && confOf("Sacramento State", m).startsWith("team:")); }
  { const map = confMap({ ats: { teams: [["Georgia", "SEC"], ["Alabama", "SEC"], ["Texas", "SEC"], ["LSU", "SEC"], ["Ohio State", "Big Ten"], ["Michigan", "Big Ten"], ["Notre Dame", "Independent"], ["Navy", "AAC"]].map(([team, conf]) => ({ team, conf })) } });
    const games = [{ id: "g1", home: "Alabama", away: "Georgia" }, { id: "g2", home: "Ohio State", away: "Michigan" }, { id: "g3", home: "Notre Dame", away: "Navy" }];
    const chk = (team, burned, extra = {}) => survivorCheck({ rule: "conf", team, games, burned: new Set(burned), map, ...extra });
    check("server: conference lock refuses any team from a burned conference", /burned the SEC/.test(chk("Alabama", ["SEC"]) || "") && chk("Ohio State", ["SEC"]) === null);
    check("server: only the picked team's conference burns, so the other side of a nonconference game stays open", chk("Navy", ["Independents"]) === null && /Independents/.test(chk("Notre Dame", ["Independents"]) || ""));
    check("server: free pick when every team on the slate is from a burned conference", chk("Georgia", ["SEC", "Big Ten", "Independents", "AAC"]) === null);
    check("server: a void game does not count as a legal option", chk("Georgia", ["SEC", "Big Ten"], { voids: new Set(["g3"]) }) === null && /SEC/.test(chk("Georgia", ["SEC", "Big Ten"]) || ""));
    check("server: Run 1 keeps the no-repeat team rule", /already used Georgia/.test(survivorCheck({ rule: "team", team: "Georgia", games, usedTeams: ["Georgia"] }) || "") && survivorCheck({ rule: "team", team: "Alabama", games, usedTeams: ["Georgia"] }) === null); }
  const cl = closingLines([{ games: [{ id: "e1", kickoff: "2026-11-07T18:00:00Z" }, { id: "e2", kickoff: "2026-11-07T18:00:00Z" }, { id: "e3", kickoff: "2026-11-07T23:00:00Z" }, { id: "g4", kickoff: "2026-11-07T18:00:00Z" }, { id: "e5", kickoff: "2026-11-07T18:00:00Z" }] }],
    { lines: { 1: -7, 2: 3.5, 3: -1.5, 4: -2.5 } }, { games: { 5: { l: -10.5 } } }, Date.parse("2026-11-07T20:00:00Z"));
  check("closing lines use the half point rule, the game log, and only started games", cl.e1 === -7.5 && cl.e2 === 3.5 && cl.e3 === undefined && cl.g4 === undefined && cl.e5 === -10.5, JSON.stringify(cl));
  check("half point: home -7 becomes -7.5", halfPoint(-7, true) === -7.5);
  check("half point: home +3 becomes +3.5", halfPoint(3, false) === 3.5);
  check("half point: pick'em gives the dog the half", halfPoint(0, true) === -0.5 && halfPoint(0, false) === 0.5);

  await setKv("config", { season: 2026, currentWeek: null });
  await setKv("rankings", seed);
  let v = await autoView(Date.now(), await getConfig());
  check("view flags a schedule that never ran", v.flags.some((f) => f.key === "never"));

  // ---- Monday: the preview posts ----
  const dueAt = async (iso) => dueJobs(CT(iso), await getConfig(), { runs: {} });
  check("preview waits for Monday 9 a.m.", !(await dueAt("2026-11-02T08:50:00-06:00")).includes("preview"));
  check("preview is due Monday morning", (await dueAt("2026-11-02T09:19:00-06:00")).includes("preview"));
  check("preview window ends at the Tuesday slate", !(await dueAt("2026-11-03T13:10:00-06:00")).includes("preview"));
  const pvOut = await runJob("preview", { now: CT("2026-11-02T09:19:00-06:00") });
  check("preview builds", pvOut.ran.preview.ok && /10 games/.test(pvOut.ran.preview.msg), JSON.stringify(pvOut.ran.preview));
  {
    const firstLine = (await getKv("preview", null)).first.e101;
    slateGames[0][4] = "-8";
    const again = await runJob("preview", { now: CT("2026-11-02T15:00:00-06:00") });
    const pv2 = await getKv("preview", null);
    check("a repull moves the preview but keeps the first line", pv2.games.find((g) => g.id === "e101").homeLine === -8.5 && pv2.first.e101 === firstLine && firstLine === -7.5 && /1 line moved/.test(again.ran.preview.msg), JSON.stringify(again.ran.preview));
    slateGames[0][4] = "-7";
    delete pv2.first; await setKv("preview", pv2);
    await runJob("preview", { now: CT("2026-11-02T15:05:00-06:00") });
    const pv3 = await getKv("preview", null);
    check("a preview saved before this change starts from its saved lines", pv3.first.e101 === -8.5);
    pv3.first.e101 = -7.5; await setKv("preview", pv3);
  }
  const pvSaved = await getKv("preview", null);
  check("preview uses the slate rule and half points", pvSaved.games.map((g) => g.id.slice(1)).join(",") === "101,102,103,104,105,107,109,108,110,111" && pvSaved.games[0].homeLine === -7.5 && pvSaved.id === "2026-w11", JSON.stringify(pvSaved.games[0]));
  check("preview saves no week", !(await getWeek("2026-w11")));
  check("preview raises no slate flags", !(await getKv("auto", {})).flags.some((f) => f.job === "slate"));
  await setKv("preview", { ...pvSaved, deadline: "2099-01-01T00:00:00.000Z" }); // state uses the real clock
  const picker = { id: "p9", name: "Test", is_commish: false };
  let pvState = await buildState(picker);
  check("pickers get the preview before a slate exists", pvState.preview && !pvState.preview.set && pvState.preview.games.length === 10, JSON.stringify(pvState.preview).slice(0, 200));
  await setKv("preview", pvSaved);

  // ---- Tuesday 1:30 p.m.: the slate builds ----
  let out = await tick({ now: CT("2026-11-03T13:30:00-06:00") });
  check("Tuesday run builds the slate", out.ran && out.ran.slate && out.ran.slate.ok, JSON.stringify(out.ran && out.ran.slate));
  const cfg = await getConfig();
  const w = await getWeek(cfg.currentWeek);
  check("week id and draft status, with the week read from the games", w && w.id === "2026-w11" && w.week === 11 && w.status === "draft", w && w.id);
  check("deadline is Saturday 10:15 a.m. CST", w.deadline === "2026-11-07T16:15:00.000Z", w.deadline);
  const order = w.games.map((g) => g.espnId).join(",");
  check("5 top games then 5 tightest", order === "101,102,103,104,105,107,109,108,110,111", order);
  check("whole line gets the half point", w.games.find((g) => g.espnId === "101").homeLine === -7.5);
  check("pick'em gets the half point", w.games.find((g) => g.espnId === "107").homeLine === -0.5);
  check("10 a.m. and Friday games left out", !w.pool.some((g) => ["113", "114"].includes(g.espnId)));
  check("The Computer has FPI lines", w.games.every((g) => typeof g.modelLine === "number" && g.modelSource === "ESPN FPI"));
  check("pool holds swap options", w.pool.length === 12, String(w.pool.length));
  check("the Tuesday slate ranks by the AP poll before the CFP rankings are out", w.ranks === "ap" && /Ranks: AP poll of /.test(w.source), w.ranks + " " + w.source);

  // ---- Tuesday night: the CFP rankings come out and rebuild the draft (Benton, Nov 28) ----
  {
    const sat7 = { y: 2026, m: 11, d: 7 };
    check("CFP fresh: released this week counts", cfpFresh({ teams: [{}], date: "2026-11-04T01:00Z" }, sat7, "2026-11-04T03:00:00Z"));
    check("CFP fresh: last week's list does not count", !cfpFresh({ teams: [{}], date: "2026-10-28T01:00Z" }, sat7, "2026-10-28T03:00:00Z"));
    check("CFP fresh: an old list seen for the first time this week does not count", !cfpFresh({ teams: [{}], date: "2026-01-20T01:00Z" }, sat7, "2026-11-04T03:00:00Z"));
    check("CFP fresh: with no first seen time, ESPN's date decides", cfpFresh({ teams: [{}], date: "2026-11-04T01:00Z" }, sat7, null) && !cfpFresh({ teams: [{}], stamp: "x" }, sat7, null));
    const keepAuto = await getKv("auto", {}), keepR = await getKv("rankings", {});
    // CFP ranks Rice 3rd, so Wake Forest at Rice becomes ranked against ranked and moves into the top 5.
    const cfpPoll = (date) => ({ name: "College Football Playoff Rankings", shortName: "CFP Rankings", type: "cfp", date,
      ranks: Object.values(teams).filter((t) => rankOf(+t.id) < 99 || +t.id === 35).map((t) => ({ current: +t.id === 35 ? 3 : +t.id, previous: 0, points: 0, recordSummary: "7-1", team: t })) });
    polls.rankings.push(cfpPoll("2026-11-04T01:00Z"));
    let r = await runJob("rankings", { now: CT("2026-11-03T21:00:00-06:00") });
    let cw = await getWeek("2026-w11");
    check("a CFP release rebuilds the AP draft with the CFP ranks", r.ran.rankings.ok && cw.ranks === "cfp" && /CFP rankings of /.test(cw.source) && cw.games.slice(0, 5).some((g) => g.espnId === "109") && cw.games.find((g) => g.espnId === "109").homeRank === 3, r.ran.rankings.msg + " | " + cw.games.map((g) => g.espnId).join(","));
    check("the rebuild says which games came in and out", /Rebuilt the Week 11 draft with the CFP rankings/.test(r.ran.rankings.msg) && /In: Houston at Hawai'i\. Out: Kansas at Indiana\./.test(r.ran.rankings.msg), r.ran.rankings.msg);
    const lg = await q("select * from log order by id desc limit 3").catch(() => []);
    check("the public log names the CFP rebuild", lg.some((x) => /CFP/.test(JSON.stringify(x))), JSON.stringify(lg).slice(0, 300));
    r = await runJob("rankings", { now: CT("2026-11-03T21:30:00-06:00") });
    check("the same CFP list does not rebuild again", (await getWeek("2026-w11")).builtAt === cw.builtAt);
    // Back to the AP draft with a swap; a newer CFP list then leaves it alone with a flag.
    polls.rankings.pop();
    await setKv("rankings", keepR);
    await runJob("slate", { now: CT("2026-11-03T21:40:00-06:00"), force: true });
    cw = await getWeek("2026-w11");
    check("Rebuild from ESPN with no fresh CFP list goes back to AP", cw.ranks === "ap" && cw.games.map((g) => g.espnId).join(",") === order, cw.ranks + " " + cw.games.map((g) => g.espnId).join(","));
    await putWeek({ ...cw, swaps: [{ out: "x", in: "y", at: "2026-11-03T22:00:00Z" }] });
    polls.rankings.push(cfpPoll("2026-11-04T02:00Z"));
    r = await runJob("rankings", { now: CT("2026-11-03T22:00:00-06:00") });
    cw = await getWeek("2026-w11");
    check("a draft with swaps is not rebuilt, and a flag says how to", cw.ranks === "ap" && (await getKv("auto", {})).flags.some((f) => f.key.startsWith("cfpswaps:")), r.ran.rankings.msg);
    polls.rankings.pop();
    await putWeek({ ...cw, swaps: [] });
    await setKv("rankings", keepR); await setKv("auto", keepAuto);
    await q("delete from log where action like '%CFP%' or action like 'Rebuilt%' or (action = 'Updated rankings' and detail like '%CFP%')").catch(() => {});
  }

  const a1 = await getKv("auto", {});
  check("no-line game is flagged", a1.flags.some((f) => f.msg.includes("No line yet")));
  check("pick'em is flagged for review", a1.flags.some((f) => f.msg.includes("pick'em")));
  const R1 = await getKv("rankings", {});
  check("AP poll refreshed from ESPN", R1.ap && R1.ap.teams[0].team === "Miami" && R1.ap.teams[0].prev === 2);
  check("FPI covers every team listed", R1.power.fpi.teams.length === 30 && R1.power.fpi.teams.some((t) => t.team === "San José State"));
  check("SP+ kept as loaded", R1.power.sp.teams.length === seed.power.sp.teams.length);
  check("r/CFB poll read from its page", R1.reddit && R1.reddit.teams.length === 25 && R1.reddit.teams[0].team === "Miami" && R1.reddit.teams[0].fpv === 229 && R1.reddit.asOf === "Week 9", JSON.stringify(R1.reddit && R1.reddit.teams[0]));
  check("r/CFB mascots dropped to school names", ["Texas A&M", "Hawai'i", "San José State", "Miami (OH)", "Penn State"].every((n) => R1.reddit.teams.some((t) => t.team === n)));
  check("r/CFB movement read from the change column", R1.reddit.teams[2].prev === 9 && R1.reddit.teams[3].prev === 3 && R1.reddit.teams[4].prev === "NR");
  check("r/CFB others receiving votes", R1.reddit.others.length === 5 && R1.reddit.others[0].team === "UTSA");

  // ---- game log: the first run fills weeks 1 to now ----
  check("first run fills the team game log", out.ran.gamelog && out.ran.gamelog.ok, JSON.stringify(out.ran.gamelog));
  let tg = await getKv("teamGames", {});
  check("game log keeps scores, line, and total", tg.games["901"] && tg.games["901"].hs === 30 && tg.games["901"].l === -6.5 && tg.games["901"].t === 50.5 && tg.games["901"].wk === 9, JSON.stringify(tg.games["901"]));
  check("game log marks the backfill done", !!tg.backfilledAt && tg.weeksDone.includes(9) && tg.weeksDone.includes(10) && !tg.weeksDone.includes(11));
  check("game log leaves out unplayed games", !tg.games["101"]);

  // ---- second Tuesday run does not rebuild ----
  out = await tick({ now: CT("2026-11-03T14:30:00-06:00") });
  check("slate is not rebuilt on the next hour", !(out.ran && out.ran.slate));
  check("game log backfill does not repeat", !out.ran.gamelog);
  check("old lines job runs after the backfill", out.ran.lines && out.ran.lines.ok, JSON.stringify(out.ran.lines));
  tg = await getKv("teamGames", {});
  check("old line read through a linked odds record, favorite on the road", tg.games["903"].l === 3.5 && tg.games["903"].t === 47.5, JSON.stringify(tg.games["903"]));
  check("old line prefers DraftKings and its close line", tg.games["904"].l === -2.5 && tg.games["904"].t === 44.5, JSON.stringify(tg.games["904"]));
  check("scoreboard line kept when only the total was missing", tg.games["902"].l === 3);

  // ---- preview follows the draft, and Refresh lines works before picks open ----
  pvState = await buildState(picker);
  check("the preview reads the draft once it exists", pvState.preview && pvState.preview.set && pvState.preview.games.length === 10 && !pvState.weeks["2026-w11"], JSON.stringify(pvState.preview).slice(0, 200));
  check("the preview hides model lines", !JSON.stringify(pvState.preview).includes("modelLine"));
  const cmState = await buildState({ ...picker, is_commish: true });
  check("the commissioner sees the same preview and keeps the draft", cmState.preview && cmState.preview.set && !!cmState.weeks["2026-w11"]);
  out = await runJob("preview", { now: CT("2026-11-03T15:00:00-06:00") });
  check("Build preview on a draft says pickers already see it", out.ran.preview.idle && /already a draft/.test(out.ran.preview.msg), JSON.stringify(out.ran.preview));
  slateGames[0][4] = "-9";
  out = await runJob("refresh", { now: CT("2026-11-03T16:00:00-06:00") });
  let rw = await getWeek("2026-w11");
  check("Refresh lines moves the draft with the half point rule", rw.games.find((g) => g.espnId === "101").homeLine === -9.5 && /1 line moved/.test(out.ran.refresh.msg), JSON.stringify(out.ran.refresh));
  check("Refresh lines updates the swap pool too", rw.pool.find((g) => g.espnId === "101").homeLine === -9.5);
  check("Refresh lines keeps the Computer's line and the week a draft", rw.status === "draft" && typeof rw.games[0].modelLine === "number" && !!rw.linesAt);
  check("Refresh lines is logged", (await q("select * from log order by id desc limit 5")).some((r) => JSON.stringify(r).includes("Refreshed lines")));
  slateGames[0][4] = "-7";

  // ---- Wednesday: opens at 6 p.m. ----
  const pvMoved = await getKv("preview", null);
  pvMoved.first.e101 = -6.5;
  await setKv("preview", pvMoved);
  out = await tick({ now: CT("2026-11-04T17:10:00-06:00") });
  check("not open before 6 p.m. Wednesday", (await getWeek("2026-w11")).status === "draft");
  out = await tick({ now: CT("2026-11-04T18:10:00-06:00") });
  check("opens at 6 p.m. Wednesday", (await getWeek("2026-w11")).status === "open", JSON.stringify(out.ran.open));
  check("opening refreshes the lines", (await getWeek("2026-w11")).games.find((g) => g.espnId === "101").homeLine === -7.5 && /1 line moved/.test(out.ran.open.msg), JSON.stringify(out.ran.open));
  {
    const op = await getWeek("2026-w11");
    check("a line that moved since the preview keeps the preview's line", op.games.find((g) => g.id === "e101").pvLine === -6.5);
    check("a line that did not move has no tag", op.games.filter((g) => g.pvLine != null).length === 1, JSON.stringify(op.games.map((g) => g.pvLine)));
    check("The Computer's first inputs are saved at the open, the market at our line", op.robo && op.robo.v === 2 && op.robo.first && op.robo.first.g.e101 && typeof op.robo.first.g.e101 === "object", JSON.stringify(op.robo && op.robo.first && op.robo.first.g.e101));
    check("The Computer saves SP+ ratings for both teams", Object.values(op.robo.first.g).some((x) => Array.isArray(x.sp)), JSON.stringify(op.robo.first.g));
    check("the job message says what happened, in the past tense", /^Opened Week 11 picks\. Checked 10 games\./.test(out.ran.open.msg), out.ran.open.msg);
    const aO = await getKv("auto", {});
    check("the refresh row says it ran inside Open picks", /^Ran as part of Open picks for Week 11/.test(aO.runs.refresh.msg), aO.runs.refresh.msg);
  }
  slateGames[0][4] = "-10";
  out = await runJob("refresh", { now: CT("2026-11-04T18:30:00-06:00") });
  rw = await getWeek("2026-w11");
  check("lines cannot move once picks open", out.ran.refresh.idle && /were final/.test(out.ran.refresh.msg) && rw.games.find((g) => g.espnId === "101").homeLine === -7.5, JSON.stringify(out.ran.refresh));
  slateGames[0][4] = "-7";
  // If ESPN fails at the open, picks still open on the saved lines and a flag says so.
  await putWeek({ ...rw, status: "draft" }); failScoreboard = true;
  out = await runJob("open", { force: true, now: CT("2026-11-04T18:40:00-06:00") });
  failScoreboard = false;
  const aOpen = await getKv("auto", {});
  check("a failed refresh still opens picks, with a flag", (await getWeek("2026-w11")).status === "open" && aOpen.flags.some((f) => f.job === "open" && f.msg.includes("did not refresh")), JSON.stringify(out.ran.open));
  await setKv("auto", { ...aOpen, flags: aOpen.flags.filter((f) => f.job !== "open") });

  // ---- Saturday morning: lines saved for ATS ----
  await tick({ now: CT("2026-11-07T09:10:00-06:00") });
  const st = await getKv("atsAuto", {});
  check("lines saved before kickoff", st.lines && st.lines["101"] === -7, JSON.stringify(st.lines && st.lines["101"]));
  {
    const rw2 = await getWeek("2026-w11");
    check("ATS runs before the lock save the market line for the Computer", rw2.robo && rw2.robo.last.g.e101.mkt === -7 && rw2.robo.first.at !== rw2.robo.last.at, JSON.stringify(rw2.robo && rw2.robo.last.g.e101));
    const before = JSON.stringify(rw2.robo.last);
    slateGames[0][4] = "-9";
    await runJob("ats", { now: CT("2026-11-07T10:30:00-06:00") });
    slateGames[0][4] = "-7";
    check("after the lock the Computer's inputs stay frozen", JSON.stringify((await getWeek("2026-w11")).robo.last) === before);
    const fl = await getKv("atsAuto", {});
    check("the first line seen is kept when the line moves", fl.first && fl.first["101"] && fl.first["101"].l === -7 && fl.lines["101"] === -9, JSON.stringify(fl.first && fl.first["101"]) + " last " + fl.lines["101"]);
  }

  // ---- Saturday afternoon: live scores, a postponement, a failure ----
  live = { 103: { state: "post", completed: true, name: "STATUS_FINAL", away: 10, home: 35 }, 105: { state: "in", completed: false, name: "STATUS_IN_PROGRESS", away: 7, home: 14 }, 108: { state: "pre", completed: false, name: "STATUS_POSTPONED", away: 0, home: 0 } };
  out = await tick({ now: CT("2026-11-07T13:10:00-06:00") });
  let wk = await getWeek("2026-w11");
  check("final score saved", wk.results.e103 && wk.results.e103.final && wk.results.e103.home === 35);
  check("live score saved, not final", wk.results.e105 && !wk.results.e105.final && wk.results.e105.home === 14);
  check("live game keeps quarter and clock", wk.results.e105.period === 3 && wk.results.e105.dclock === "4:12" && wk.results.e105.clock === 252 && !!wk.results.e105.at, JSON.stringify(wk.results.e105));
  check("week records when scores were pulled", !!wk.scoresAt);
  live[105] = { ...live[105], period: 4, dclock: "2:05", clock: 125 };
  await tick({ now: CT("2026-11-07T13:40:00-06:00") });
  wk = await getWeek("2026-w11");
  check("clock moves even when the score does not", wk.results.e105.period === 4 && wk.results.e105.dclock === "2:05" && wk.results.e105.home === 14, JSON.stringify(wk.results.e105));
  let a2 = await getKv("auto", {});
  check("postponed game flagged", a2.flags.some((f) => f.key === "dead:2026-w11:e108"));
  {
    // A game pushed to Sunday keeps its slot and takes ESPN's new kickoff.
    const mv = slateGames.find((g) => g[0] === 108), was = mv[3];
    mv[3] = "2026-11-08T12:00:00-06:00";
    await tick({ now: CT("2026-11-07T13:50:00-06:00") });
    const g108 = (await getWeek("2026-w11")).games.find((g) => g.id === "e108");
    check("a moved kickoff follows ESPN", Date.parse(g108.kickoff) === Date.parse("2026-11-08T12:00:00-06:00"), g108.kickoff);
    mv[3] = was;
    await tick({ now: CT("2026-11-07T13:55:00-06:00") });
  }

  failScoreboard = true;
  out = await tick({ now: CT("2026-11-07T14:10:00-06:00") });
  a2 = await getKv("auto", {});
  check("ESPN failure becomes a flag with the manual fallback", a2.flags.some((f) => f.key === "scores:failed" && f.msg.includes("enter scores by hand")), a2.flags.map((f) => f.key).join(","));
  failScoreboard = false;
  out = await runJob("scores", { now: CT("2026-11-07T14:20:00-06:00") });
  a2 = await getKv("auto", {});
  check("manual Pull scores clears the failure", out.ran.scores.ok && !a2.flags.some((f) => f.key === "scores:failed"));

  // ---- backup score sources (Nov 21, 1.58) ----
  {
    check("backup names map to ours", backupTeam("Ohio St.") === "Ohio State" && backupTeam("Western Mich.") === "Western Michigan" && backupTeam("Miami (OH)") === "Miami (OH)" && backupTeam("Miami (FL)") === "Miami" && backupTeam("Texas Tech Red Raiders") === "Texas Tech" && backupTeam("Texas Longhorns") === "Texas" && backupTeam("Michigan Wolverines") === "Michigan" && backupTeam("Ohio Bobcats") === "Ohio" && backupTeam("Hawaii Rainbow Warriors") === "Hawai'i" && backupTeam("San Jose St.") === "San José State" && expand("Fla. Atlantic") === "Florida Atlantic");
    const saved = await getWeek("2026-w11"), savedAuto = await getKv("auto", {});
    const gs = [...saved.games].sort((x, y) => x.slot - y.slot);
    const NC = { "Ohio State": "Ohio St.", "San José State": "San Jose St.", "Hawai'i": "Hawaii" };
    const nn = (t) => NC[t] || t;
    ncaaFeed = (url) => url.includes("/2026/11/") ? gs.map((g, i) =>
      i === 0 ? ng(nn(g.home), nn(g.away), "10", "24", "live", "3rd", "08:42", g.kickoff) // listed the other way round
      : i === 1 ? ng(nn(g.away), nn(g.home), "31", "17", "final", "FINAL", "00:00", g.kickoff)
      : i === 2 ? ng(nn(g.away), nn(g.home), "7", "14", "live", "HALF", "00:00", g.kickoff)
      : ng(nn(g.away), nn(g.home), "", "", "pre", "", "", g.kickoff)) : [];
    failScoreboard = true;
    backupUrls.length = 0;
    out = await runJob("scores", { now: CT("2026-11-07T14:40:00-06:00") });
    let w = await getWeek("2026-w11"), a3 = await getKv("auto", {}), st = await buildState({ ...picker, is_commish: true });
    const r0 = w.results[gs[0].id], r1 = w.results[gs[1].id], r2 = w.results[gs[2].id];
    check("when ESPN fails, scores come from NCAA.com", out.ran.scores.ok && out.ran.scores.msg.includes("Scores came from NCAA.com") && backupUrls[0] === `${NCAA_BASE}/scoreboard/football/fbs/2026/11/all-conf`, JSON.stringify(out.ran.scores));
    check("NCAA.com scores save in the slate's order, with the quarter and clock", r0 && r0.via === "ncaa" && r0.away === 24 && r0.home === 10 && r0.period === 3 && r0.dclock === "8:42" && r0.clock === 522 && !r0.final, JSON.stringify(r0));
    check("NCAA.com finals and halftime read right", r1 && r1.final && r1.away === 31 && r1.home === 17 && r2 && r2.status === "Halftime" && r2.period === 2 && !r2.final, JSON.stringify([r1, r2]));
    check("a backup never moves a kickoff", gs.every((g) => w.games.find((x) => x.id === g.id).kickoff === g.kickoff));
    check("a backup run flags which source gave the scores", a3.flags.some((f) => f.key === "backup:used" && f.msg.includes("NCAA.com")) && st.log.some((l) => l.action === "Updated scores from NCAA.com"));
    // NCAA.com down too: The Odds API, with mascots in the names.
    ncaaFeed = null;
    process.env.ODDS_API_KEY = "test-key";
    oddsFeed = [
      { home_team: "Georgia Bulldogs", away_team: "Florida Gators", commence_time: gs[0].kickoff, completed: false, scores: [{ name: "Georgia Bulldogs", score: "27" }, { name: "Florida Gators", score: "13" }] },
      ...gs.slice(1).map((g, i) => ({ home_team: g.home + (i % 2 ? " Tigers" : ""), away_team: g.away, commence_time: g.kickoff, completed: i === 0, scores: i < 2 ? [{ name: g.home + (i % 2 ? " Tigers" : ""), score: "20" }, { name: g.away, score: "21" }] : null })),
    ];
    backupUrls.length = 0;
    out = await runJob("scores", { now: CT("2026-11-07T14:45:00-06:00") });
    w = await getWeek("2026-w11"); a3 = await getKv("auto", {});
    const o0 = w.results[gs[0].id];
    check("when NCAA.com fails too, scores come from The Odds API", out.ran.scores.ok && out.ran.scores.msg.includes("Scores came from The Odds API") && out.ran.scores.msg.includes("NCAA.com:") && backupUrls.some((u) => u.startsWith(ODDS_BASE)), JSON.stringify(out.ran.scores));
    check("Odds API scores match by name with the mascot dropped", gs[0].home === "Georgia" ? o0.home === 27 && o0.away === 13 && o0.via === "odds" : o0.via === "odds", JSON.stringify(o0));
    check("the Odds API asks for finals once a game could be over, and saves its credits left", backupUrls.some((u) => u.includes("daysFrom=1")) && (await getKv("oddsApi", {})).remaining === 480);
    check("the Odds API flag says the game clock is missing", a3.flags.some((f) => f.key === "backup:used" && f.msg.includes("no game clock")));
    await setKv("oddsApi", { remaining: 10 });
    out = await runJob("scores", { now: CT("2026-11-07T14:50:00-06:00") });
    a3 = await getKv("auto", {});
    check("a near empty Odds API month is skipped, and all sources down is a flag", !out.ran.scores.ok && out.ran.scores.msg.includes("credits left") && a3.flags.some((f) => f.key === "scores:failed"), JSON.stringify(out.ran.scores));
    delete process.env.ODDS_API_KEY;
    out = await runJob("scores", { now: CT("2026-11-07T14:55:00-06:00") });
    check("no key means the Odds API is skipped with a plain reason", !out.ran.scores.ok && out.ran.scores.msg.includes("not set up"), JSON.stringify(out.ran.scores));
    // Test backup scores: both sources, nothing saved.
    const before = JSON.stringify((await getWeek("2026-w11")).results);
    ncaaFeed = (url) => url.includes("/2026/11/") ? gs.map((g) => ng(nn(g.away), nn(g.home), "3", "0", "live", "1st", "12:00", g.kickoff)) : [];
    process.env.ODDS_API_KEY = "test-key";
    const tb = await testBackups(CT("2026-11-07T15:00:00-06:00"));
    check("Test backup scores reports both sources and saves no scores", tb.ncaa.includes(`Matched ${gs.length} of ${gs.length} Week 11 games (${gs.length} live`) && tb.odds.startsWith("The Odds API: worked.") && tb.odds.includes("480 credits left") && JSON.stringify((await getWeek("2026-w11")).results) === before, JSON.stringify(tb));
    ncaaFeed = null; delete process.env.ODDS_API_KEY;
    const tb2 = await testBackups(CT("2026-11-07T15:00:00-06:00"));
    check("Test backup scores says plainly when a source fails", tb2.ncaa.includes("NCAA.com: failed.") && tb2.odds.includes("not set up"), JSON.stringify(tb2));
    failScoreboard = false; oddsFeed = null;
    out = await runJob("scores", { now: CT("2026-11-07T15:00:00-06:00") });
    a3 = await getKv("auto", {});
    check("ESPN back clears the backup flag", out.ran.scores.ok && !out.ran.scores.msg.includes("came from") && !a3.flags.some((f) => f.job === "backup"));
    await putWeek(saved);
    await setKv("auto", savedAuto);
    await q("delete from kv where key = $1", ["oddsApi"]);
  }

  // ---- commissioner enters one score by hand ----
  wk = await getWeek("2026-w11");
  wk.results.e109 = { away: 21, home: 20, final: true, void: false, src: "manual" };
  await putWeek(wk);

  // ---- all games end; ESPN says something else for the manual game ----
  live = {};
  for (const g of slateGames) live[g[0]] = { state: "post", completed: true, name: "STATUS_FINAL", away: 17, home: 24 };
  live[108] = { state: "pre", completed: false, name: "STATUS_POSTPONED", away: 0, home: 0 };
  await tick({ now: CT("2026-11-08T00:10:00-06:00") });
  wk = await getWeek("2026-w11");
  check("manual score never overwritten", wk.results.e109.away === 21 && wk.results.e109.src === "manual");
  tg = await getKv("teamGames", {});
  check("hourly run logs finished games with the line saved before kickoff", tg.games["101"] && tg.games["101"].l === -7 && tg.games["101"].hs === 24, JSON.stringify(tg.games["101"]));
  check("postponed game stays out of the game log", !tg.games["108"]);
  const tv = await teamGamesView();
  const g109 = tv.games.find((g) => g.id === "109");
  check("game log shows the hand-entered score", g109 && g109.as === 21 && g109.hs === 20 && g109.hand === true, JSON.stringify(g109));
  check("stored game log keeps ESPN's score", tg.games["109"].as === 17);
  check("week waits on the postponed game", wk.status === "open");

  // ---- commissioner voids the postponed game; next run marks final ----
  wk.results.e108 = { away: 0, home: 0, final: false, void: true, src: "manual" };
  await putWeek(wk);
  await tick({ now: CT("2026-11-08T01:10:00-06:00") });
  wk = await getWeek("2026-w11");
  check("week marked final when every game is final or void", wk.status === "final");
  const snap = await q("select week_id from snapshots");
  check("rankings snapshot saved with the final week", snap.some((r) => r.week_id === "2026-w11"));
  {
    // Poll check: rerun Week 11 with a CFP list that ranks Navy 3rd, so Notre Dame at Navy becomes ranked against ranked.
    let pc = await pollCheck(CT("2026-11-08T12:00:00-06:00"));
    const w11 = pc.rows.find((x) => x.id === "2026-w11");
    check("poll check says when no CFP rankings came out that week", w11 && /No new CFP rankings/.test(w11.note || ""), JSON.stringify(pc.rows));
    const sd = (await q("select data from snapshots where week_id = '2026-w11'"))[0].data;
    const cfpTeams = sd.ap.teams.map((t) => ({ ...t })).concat([{ rank: 3, team: "Navy", teamId: "36" }]);
    await q("update snapshots set data = $1::jsonb where week_id = '2026-w11'", [JSON.stringify({ ...sd, cfp: { asOf: "Nov 3, 2026", date: "2026-11-04T01:00Z", stamp: "2026-11-04T01:00Z", teams: cfpTeams } })]);
    pc = await pollCheck(CT("2026-11-08T12:00:00-06:00"));
    const r11 = pc.rows.find((x) => x.id === "2026-w11");
    check("poll check reruns a final week with the CFP ranks and lists the change", r11 && r11.in && r11.in.join() === "Notre Dame at Navy" && r11.out.join() === "Kansas at Indiana" && r11.cfpAsOf === "Nov 3, 2026", JSON.stringify(r11));
    check("poll check says when its AP rerun differs from the real slate", r11 && r11.apMatchesSlate === false, JSON.stringify(r11)); // Baylor at Texas Tech never reached the game log here
    await q("update snapshots set data = $1::jsonb where week_id = '2026-w11'", [JSON.stringify(sd)]);
  }
  const logs = (await q("select by, action from log")).map((l) => l.by + ": " + l.action);
  check("automation actions are in the public log", logs.includes("Automation: Built the slate from ESPN") && logs.includes("Automation: Marked week final") && logs.includes("Automation: Opened picks"));

  // ---- ATS records added from finished games ----
  const R2 = await getKv("rankings", {});
  const uga = R2.ats.teams.find((t) => t.team === "Georgia"), uga0 = seed.ats.teams.find((t) => t.team === "Georgia");
  // UGA won 24-17 as a 7 point favorite: a push.
  check("ATS push recorded for a game landing on the number", uga.ats.split("-")[2] === String(Number(uga0.ats.split("-")[2]) + 1), uga0.ats + " -> " + uga.ats);
  const before = JSON.stringify(R2.ats);
  await tick({ now: CT("2026-11-08T02:10:00-06:00") });
  check("ATS games are counted once", JSON.stringify((await getKv("rankings", {})).ats.teams) === JSON.stringify(R2.ats.teams));
  {
    // A late game ESPN's default scoreboard rolled past: only the Sunday game log has it. The ATS job adds it from the log, once.
    const tgl = await getKv("teamGames", {});
    tgl.games["120"] = { id: "120", wk: 11, d: "2026-11-08T05:30:00Z", a: "Kentucky", h: "Tennessee", as: 20, hs: 24, n: false, l: null, t: null };
    await setKv("teamGames", tgl);
    const sa = await getKv("atsAuto", {}); sa.lines["120"] = -3; await setKv("atsAuto", sa);
    const tn0 = (await getKv("rankings", {})).ats.teams.find((t) => t.team === "Tennessee").ats;
    await runJob("ats", { now: CT("2026-11-08T10:50:00-06:00") });
    const tn1 = (await getKv("rankings", {})).ats.teams.find((t) => t.team === "Tennessee").ats;
    check("a late game missing from ESPN's scoreboard is added to ATS records from the game log", Number(tn1.split("-")[0]) === Number(tn0.split("-")[0]) + 1, tn0 + " -> " + tn1);
    const cl = await q("select detail from log where action = 'Caught up team ATS records' order by id desc limit 1");
    check("the catch up is in the public log", cl.length === 1 && cl[0].detail === "Added from the game log: Kentucky at Tennessee", JSON.stringify(cl));
    await runJob("ats", { now: CT("2026-11-08T11:20:00-06:00") });
    check("a caught up game counts once", (await getKv("rankings", {})).ats.teams.find((t) => t.team === "Tennessee").ats === tn1);
  }

  // ---- r/CFB poll: a page change becomes a flag, and the paste fallback works ----
  redditHtml = "<html><body><h1>2026 Week 10</h1><div>new layout</div></body></html>";
  out = await runJob("rankings", { now: CT("2026-11-08T02:30:00-06:00") });
  let a6 = await getKv("auto", {});
  check("changed r/CFB page flags with the paste fallback", !out.ran.rankings.ok && a6.flags.some((f) => f.key === "rankings:failed" && f.msg.includes("r/CFB poll") && f.msg.includes("poll.redditcfb.com")), out.ran.rankings.msg);
  check("other rankings still saved when r/CFB fails", (await getKv("rankings", {})).reddit.asOf === "Week 9");
  {
    // Conference standings (item 64).
    const cs = await getKv("confStandings", null);
    const b12 = cs && cs.confs.find((c) => c.name === "Big 12 Conference");
    check("rankings job saves ESPN's conference standings", !!b12 && cs.confs.length === 9 && cs.source === "ESPN", JSON.stringify(cs && cs.confs.length));
    check("standings sort by conference PCT, ties keep ESPN's order", b12 && b12.teams.map((t) => t.team).join(",") === "Utah,Texas Tech,BYU,Houston,Baylor,Arizona,Arizona State,UCF,TCU,Kansas,Colorado,Kansas State", b12 && b12.teams.map((t) => t.team).join(","));
    const ut = b12 && b12.teams[0];
    check("a standings row keeps conference and overall records, points, home, away", ut && ut.conf.w === 7 && ut.all.w === 10 && ut.pf === 300 && ut.home === "5-0" && ut.away === "5-0" && ut.streak === "W2", JSON.stringify(ut));
    standingsBad = true;
    const o2 = await runJob("rankings", { now: CT("2026-11-08T02:40:00-06:00") });
    standingsBad = false;
    check("a bad standings feed keeps the saved tables and flags", JSON.stringify((await getKv("confStandings", null)).confs) === JSON.stringify(cs.confs) && /Conference standings: ESPN's standings looked wrong/.test(o2.ran.rankings.msg), o2.ran.rankings.msg);
    const alt = parseStandings({ children: Array.from({ length: 9 }, (_, c) => ({ name: "C" + c, standings: { entries: Array.from({ length: 12 }, (_, i) => ({ team: { location: `T${c}-${i}` }, stats: [{ name: "wins", value: 5 }, { name: "losses", value: i }, { name: "vsconf_wins", value: 3 }, { name: "vsconf_losses", value: i % 4 }, { name: "vsconf_pointsFor", value: 99 }] })) } })) });
    check("standings read stats sent as separate wins and losses", alt.confs[0].teams[0].all.w === 5 && alt.confs[0].teams[0].conf.w === 3 && alt.confs[0].teams[0].cpf === 99 && alt.noConf === 0, JSON.stringify(alt.confs[0].teams[0]));
  }
  check("a partial rankings failure says what else happened", /No change: |Updated /.test(out.ran.rankings.msg) && /r\/CFB poll: /.test(out.ran.rankings.msg), out.ran.rankings.msg);
  const pasted = parseRedditText(pastedTable);
  check("pasted r/CFB table reads the same as the page", pasted.teams.length === 25 && pasted.teams[21].team === "Hawai'i" && pasted.teams[0].fpv === 229 && pasted.asOf === "Week 9");
  let threw = false; try { parseRedditText("not a poll"); } catch { threw = true; }
  check("pasting something else is refused", threw);
  redditHtml = redditPage(9);

  // ---- old lines: a feed with nothing to give stops the job ----
  tg = await getKv("teamGames", {});
  for (let i = 0; i < 12; i++) tg.games["77" + i] = { id: "77" + i, wk: 2, d: "2026-09-06T17:00:00Z", a: "Rice", h: "Navy", as: 10, hs: 20, n: false, l: null, t: null };
  await setKv("teamGames", tg);
  out = await runJob("lines", { now: CT("2026-11-08T03:00:00-06:00") });
  let a5 = await getKv("auto", {});
  check("empty odds feed stops the lines job with a flag", !out.ran.lines.ok && a5.flags.some((f) => f.key === "lines:failed" && f.msg.includes("points only")), out.ran.lines.msg);
  out = await tick({ now: CT("2026-11-08T04:10:00-06:00") });
  check("stopped lines job does not run on the schedule", !out.ran.lines);
  tg = await getKv("teamGames", {});
  tg.games["903"] = { id: "903", wk: 9, d: "2026-10-31T16:00:00Z", a: "Kentucky", h: "Tennessee", as: 24, hs: 20, n: false, l: null, t: null };
  await setKv("teamGames", tg);
  out = await runJob("lines", { now: CT("2026-11-08T04:20:00-06:00") });
  check("a tap on a stopped lines job tries again and reports what it found", out.ran.lines.ok && /Added 1 line/.test(out.ran.lines.msg) && !(await getKv("teamGames", {})).linesStopped, out.ran.lines.msg);
  tg = await getKv("teamGames", {});
  for (const k of Object.keys(tg.games)) if (k.startsWith("77")) delete tg.games[k];
  await setKv("teamGames", tg);

  // ---- the schedule stops: a stale flag shows ----
  v = await autoView(CT("2026-11-08T08:00:00-06:00"), await getConfig());
  check("a normal gap of a few hours raises no flag", !v.flags.some((f) => f.key === "stale"));
  v = await autoView(CT("2026-11-08T18:00:00-06:00"), await getConfig());
  check("missed schedule shows a flag", v.flags.some((f) => f.key === "stale" && f.level === "warn"));

  // ---- game log rechecks the last two weeks on Sunday; a failed week becomes a flag ----
  failWeek = 10;
  out = await tick({ now: CT("2026-11-08T09:30:00-06:00") });
  let a4 = await getKv("auto", {});
  check("Sunday run rechecks the game log", out.ran.gamelog && out.ran.gamelog.ok, JSON.stringify(out.ran.gamelog));
  check("a week ESPN skips becomes a flag", a4.flags.some((f) => f.job === "gamelog" && f.msg.includes("week 10")), a4.flags.map((f) => f.key).join(","));
  failWeek = null;
  out = await tick({ now: CT("2026-11-08T10:30:00-06:00") });
  check("Sunday recheck runs once", !out.ran.gamelog);
  out = await runJob("gamelog", { force: true, now: CT("2026-11-08T10:40:00-06:00") });
  a4 = await getKv("auto", {});
  check("Fill game log button refills and clears the flag", out.ran.gamelog.ok && !a4.flags.some((f) => f.job === "gamelog"), out.ran.gamelog.msg);

  // ---- SP+ and VSiN: button only ----
  out = await tick({ now: CT("2026-11-08T11:10:00-06:00") });
  check("ratings never run on the schedule", !out.ran.ratings);
  check("ESPN short names read as schools", teamOf("N. Dakota St (7-2)") === "North Dakota State" && teamOf("Ohio St. (6-2)") === "Ohio State" && teamOf("Oklahoma St.") === "Oklahoma State" && teamOf("Sac State (2-7)") === "Sacramento State" && teamOf("Hawai'i") === "Hawai'i" && teamOf("Miami (Ohio)") === "Miami (OH)" && teamOf("Miami (8-0)") === "Miami");
  // Week 11 is final, so VSiN's article for Week 12 is the one to read. The hub links Week 12.
  vsWeekUrl = "week-12-";
  const r0 = await getKv("rankings", {});
  out = await runJob("ratings", { now: CT("2026-11-08T11:20:00-06:00") });
  let rr = await getKv("rankings", {});
  const ga = (k) => rr.power[k].teams.find((t) => t.team === "Georgia");
  check("Update ratings saves SP+ and VSiN", out.ran.ratings.ok && rr.power.sp.teams.length === 138 && rr.power.vsin.teams.length === 138 && rr.power.sp.asOf === "Nov 8, 2026" && rr.power.vsin.source.includes("Week 12"), out.ran.ratings.msg);
  check("SP+ comes from the ratings table, not the résumé table", ga("sp").rating === spPage.list.find((t) => t.team === "Georgia").rating, JSON.stringify(ga("sp")));
  check("VSiN names like Mississippi and Louisiana-Monroe match", !!rr.power.vsin.teams.find((t) => t.team === "Ole Miss") && !!rr.power.vsin.teams.find((t) => t.team === "UL Monroe"));
  check("ratings keep the polls and FPI", JSON.stringify(rr.ap) === JSON.stringify(r0.ap) && JSON.stringify(rr.power.fpi) === JSON.stringify(r0.power.fpi));
  out = await runJob("ratings", { now: CT("2026-11-08T11:30:00-06:00") });
  check("a second tap with no new numbers says so", out.ran.ratings.ok && /SP\+ has not changed/.test(out.ran.ratings.msg) && /VSiN has not changed/.test(out.ran.ratings.msg), out.ran.ratings.msg);
  // Hub link gone: falls back to the usual address. Old article: refused.
  vsHub = "<html></html>"; vsWeekUrl = "week-11-"; vsPage = vsinPage({ shift: 2, date: "2026-10-20T12:00:00Z" });
  spPage = espnSpPage({ shift: 9 });
  out = await runJob("ratings", { now: CT("2026-11-08T11:40:00-06:00") });
  let a7 = await getKv("auto", {});
  check("a big jump or an old article flags and saves nothing", !out.ran.ratings.ok && /moved an average/.test(out.ran.ratings.msg) && /VSiN ratings article/.test(out.ran.ratings.msg) && a7.flags.some((f) => f.key === "ratings:failed" && f.msg.includes("Manual backups")) && JSON.stringify((await getKv("rankings", {})).power) === JSON.stringify(rr.power), out.ran.ratings.msg);
  spPage = espnSpPage({ broken: true }); vsPage = vsinPage({ shift: 2, date: "2026-11-08T12:00:00Z" });
  out = await runJob("ratings", { now: CT("2026-11-08T11:50:00-06:00") });
  rr = await getKv("rankings", {});
  check("one source failing still saves the other", !out.ran.ratings.ok && /Updated VSiN/.test(out.ran.ratings.msg) && /SP\+: /.test(out.ran.ratings.msg) && rr.power.vsin.source.includes("Week 11"), out.ran.ratings.msg);
  spPage = espnSpPage();

  // ---- jobs with nothing to do say so ----
  out = await runJob("open", { now: CT("2026-11-08T12:00:00-06:00") });
  check("a job with nothing to do is not called Worked", out.ran.open.ok && out.ran.open.idle && /Week 11 was final/.test(out.ran.open.msg), JSON.stringify(out.ran.open));
  check("the idle run is saved for the panel", (await getKv("auto", {})).runs.open.idle === true);
  out = await runJob("scores", { now: CT("2026-11-08T12:00:00-06:00") });
  check("scores with no locked week say what the week was", out.ran.scores.idle && /Week 11 was final/.test(out.ran.scores.msg), JSON.stringify(out.ran.scores));

  // ---- page visits run overdue work ----
  const cfg0 = await getConfig();
  await putWeek({ id: "2026-w12", season: 2026, week: 12, deadline: "2026-11-14T16:15:00Z", status: "open", scored: true, results: {}, games: [{ id: "e999", espnId: "999", slot: 1, away: "Rice", home: "Navy", homeLine: -21.5, kickoff: "2026-11-14T17:00:00Z" }] });
  await setKv("config", { ...cfg0, currentWeek: "2026-w12" });
  const visit = (t) => buildState(picker, { poll: true, now: CT(t) });
  const lr = async () => (await getKv("liveRun", null)) || { count: 0 };
  await visit("2026-11-14T11:30:00-06:00");
  check("page visits run nothing while the switch is off", (await lr()).count === 0);
  await setKv("config", { ...(await getConfig()), liveRun: { on: true, gap: 10, cap: 3 } });
  await visit("2026-11-14T10:30:00-06:00");
  check("page visits run nothing before a game kicks off", (await lr()).count === 0);
  await visit("2026-11-14T11:30:00-06:00");
  check("a page visit runs overdue scores once a game is on", (await lr()).count === 1 && (await getKv("auto", {})).runs.scores.at);
  await visit("2026-11-14T11:35:00-06:00");
  check("a second visit inside the gap runs nothing", (await lr()).count === 1);
  await visit("2026-11-14T11:45:00-06:00");
  check("the next gap runs again", (await lr()).count === 2);
  blockStatus = 429;
  const blockedState = await visit("2026-11-14T11:56:00-06:00");
  blockStatus = null;
  let aL = await getKv("auto", {});
  const coolAt = async () => { const x = await lr(); return x.coolUntil ? new Date(x.coolUntil).getTime() : null; };
  check("a 429 pauses page visits for 60 minutes with a flag, keeps the switch on, and the page still loads", (await getConfig()).liveRun.on === true && aL.flags.some((f) => f.key === "live:cool" && f.msg.includes("429") && f.msg.includes("tries it again by itself")) && (await coolAt()) === CT("2026-11-14T12:56:00-06:00") && !!blockedState.weeks, aL.flags.map((f) => f.key).join(","));
  await setKv("config", { ...(await getConfig()), liveRun: { on: true, gap: 10, cap: 10 } });
  ncaaFeed = (url) => url.includes("/2026/12/") ? [ng("Rice", "Navy", "14", "10", "live", "3rd", "08:42", "2026-11-14T17:00:00Z")] : [];
  const espnBefore = espnBoardCalls;
  await visit("2026-11-14T12:10:00-06:00");
  const w12 = await getWeek("2026-w12");
  check("during the rest a page visit still runs scores, through NCAA.com, without calling ESPN", (await lr()).count === 4 && espnBoardCalls === espnBefore && w12.results.e999 && w12.results.e999.via === "ncaa" && w12.results.e999.away === 14 && !!(await coolAt()), JSON.stringify([espnBoardCalls - espnBefore, w12.results]));
  await visit("2026-11-14T12:57:00-06:00");
  aL = await getKv("auto", {});
  check("after the rest a visit tries ESPN again, and a clean ESPN run ends the rest and clears the flags", (await lr()).count === 5 && espnBoardCalls > espnBefore && !(await lr()).strikes && !(await coolAt()) && !aL.flags.some((f) => f.job === "live" || f.job === "backup"));
  blockStatus = 403;
  await visit("2026-11-14T13:10:00-06:00");
  await visit("2026-11-14T14:11:00-06:00");
  blockStatus = null;
  check("a second block in a row doubles the pause to 2 hours", (await lr()).strikes === 2 && (await coolAt()) === CT("2026-11-14T16:11:00-06:00"), JSON.stringify(await lr()));
  out = await runJob("scores", { now: CT("2026-11-14T14:30:00-06:00") });
  aL = await getKv("auto", {});
  check("Pull scores now that works ends the pause", out.ran.scores.ok && !(await coolAt()) && !aL.flags.some((f) => f.job === "live"), JSON.stringify(out.ran.scores));
  check("the pause tops out at 4 hours", coolMinutes(1) === 60 && coolMinutes(2) === 120 && coolMinutes(3) === 240 && coolMinutes(6) === 240);
  await setKv("config", { ...(await getConfig()), liveRun: { on: true, gap: 10, cap: 7 } });
  await visit("2026-11-14T14:45:00-06:00");
  check("the daily cap holds", (await lr()).count === 7);
  await visit("2026-11-15T01:00:00-06:00");
  v = await autoView(CT("2026-11-15T01:00:00-06:00"), await getConfig());
  check("a postponed game stops calling ESPN after 12 hours", (await lr()).count === 7 && v.live.today === 0, JSON.stringify(v.live));
  const dr = { id: "2026-w13", status: "draft", deadline: "2026-11-21T16:15:00Z", games: [] };
  check("a page visit can run a late open", liveDue([dr], { currentWeek: dr.id }, CT("2026-11-18T18:30:00-06:00")).includes("open"));
  check("not before Wednesday 6 p.m., with the box off, or on a held week", !liveDue([dr], { currentWeek: dr.id }, CT("2026-11-18T17:30:00-06:00")).length && !liveDue([dr], { currentWeek: dr.id, autoOpen: false }, CT("2026-11-18T18:30:00-06:00")).length && !liveDue([{ ...dr, holdOpen: true }], { currentWeek: dr.id }, CT("2026-11-18T18:30:00-06:00")).length);
  ncaaFeed = null;
  await q("delete from weeks where id = $1", ["2026-w12"]);
  await q("delete from kv where key = $1", ["liveRun"]);
  await setKv("config", cfg0);
  aL = await getKv("auto", {}); await setKv("auto", { ...aL, flags: aL.flags.filter((f) => f.job !== "live" && f.job !== "scores") });

  // ---- pause ----
  await setKv("config", { ...(await getConfig()), autoPaused: true });
  out = await tick({ now: CT("2026-11-10T14:00:00-06:00") });
  check("paused automation does nothing on the schedule", out.paused === true);
  out = await runJob("slate", { now: CT("2026-11-10T14:00:00-06:00") });
  // The fake ESPN has no games on Nov 14, so the button runs and reports that plainly.
  const a3 = await getKv("auto", {});
  check("buttons still run while paused", out.ran.slate && !out.ran.slate.ok && a3.flags.some((f) => f.key === "slate:failed" && f.msg.includes("paste a slate")), out.ran.slate && out.ran.slate.msg);

  // ---- commissioner changes wait for a running job (item 63) ----
  await setKv("autolock", { until: new Date(Date.now() + 60e3).toISOString() });
  let ran = false;
  const busy = await withJobLock(async () => { ran = true; }, { waitMs: 600, stepMs: 200 });
  check("a commissioner change waits, then gives up while a job holds the lock", busy.busy === true && !ran);
  await q("delete from kv where key = 'autolock'");
  const got = await withJobLock(async () => 7, { waitMs: 600, stepMs: 200 });
  const left = await getKv("autolock", null);
  check("with no job running it saves and frees the lock", got.value === 7 && !left);

  // ---- Conference Champion Week (item 1, Nov 29): every title game, Friday and Saturday, one lock before the first kickoff ----
  {
    const keepGames = slateGames.splice(0, slateGames.length);
    const cfgKeep = await getConfig();
    await setKv("config", { ...cfgKeep, autoPaused: false, confChampSats: { 2026: "20261212" } });
    evWeek = 15;
    const cc = [
      [201, 13, 6, "2026-12-11T19:00:00-06:00", "-2.5", true, "Big 12 Championship"],   // #13 at #6
      [202, 39, 20, "2026-12-11T19:00:00-06:00", "-15.5", true, "Pac-12 Championship"], // unranked at #20
      [203, 37, 19, "2026-12-11T17:00:00-06:00", "-12.5", true, "CUSA Championship"],   // earliest kickoff, 5 p.m.
      [204, 36, 35, "2026-12-11T18:00:00-06:00", "-3.5", true, "Sun Belt Championship"],
      [205, 38, 40, "2026-12-11T20:00:00-06:00", null, false, "Mountain West Championship"], // no line yet: left out, flagged
      [206, 14, 1, "2026-12-12T11:00:00-06:00", "-3", true, "ACC Championship"],        // #14 vs #1, whole line
      [207, 31, 32, "2026-12-12T11:00:00-06:00", "-7", true, "MAC Championship"],
      [208, 11, 3, "2026-12-12T15:00:00-06:00", "-7.5", true, "SEC Championship"],      // #11 vs #3
      [209, 33, 34, "2026-12-12T19:00:00-06:00", "-7.5", true, "American Championship"],
      [210, 7, 4, "2026-12-12T19:00:00-06:00", "-11.5", true, ""],                      // Big Ten: note missing, same conference fills it
      [211, 2, 9, "2026-12-12T14:00:00-06:00", "-1.5", true, ""],                       // not a title game (different conferences): left out
      [212, 16, 17, "2026-12-12T13:00:00-06:00", "-6.5", true, "Patriot League Championship"], // any "Championship" note counts
    ];
    for (const g of cc) { slateGames.push(g.slice(0, 6)); evNotes[g[0]] = g[6]; }
    const R0 = await getKv("rankings", {});
    await setKv("rankings", { ...R0, cfp: null, ats: { ...(R0.ats || {}), teams: [{ team: "UCLA", conf: "Big Ten" }, { team: "Indiana", conf: "Big Ten" }, { team: "Ohio State", conf: "Big Ten" }, { team: "Kentucky", conf: "SEC" }] } });
    let r = await runJob("slate", { now: CT("2026-12-08T13:30:00-06:00") });
    const ccw = await getWeek("2026-w15");
    const ids = ccw ? ccw.games.map((g) => g.espnId) : [];
    check("Conference Champion Week builds from the Friday and Saturday title games", r.ran.slate.ok && ccw && ccw.confChamp === true && ids.length === 10 && ids.includes("203") && ids.includes("210") && !ids.includes("211") && !ids.includes("205"), (r.ran.slate.msg || "") + " | " + ids.join(","));
    check("Conference Champion Week locks 15 minutes before the first Friday kickoff and stays tied to its Saturday", ccw && ccw.deadline === new Date(CT("2026-12-11T16:45:00-06:00")).toISOString() && ccw.origDeadline === new Date(CT("2026-12-12T10:15:00-06:00")).toISOString() && /lock Fri 4:45 PM CT/.test(r.ran.slate.msg), ccw && ccw.deadline + " " + r.ran.slate.msg);
    check("game 1 is the best matchup by rank, then the rest by ranks added", ccw && ids[0] === "210" && ids[1] === "208" && ids[2] === "206", ids.join(","));
    check("title games keep the half point rule", ccw && ccw.games.find((g) => g.espnId === "206").homeLine === -3.5);
    const fl = (await getKv("auto", {})).flags || [];
    check("a title game with no line and a game with no title note raise flags", fl.some((f) => /No line yet for .*Hawai'i/.test(f.msg)) && fl.some((f) => /did not mark UCLA vs Indiana/.test(f.msg)), JSON.stringify(fl.map((f) => f.msg)));
    // Lines refresh from both days.
    slateGames.find((g) => g[0] === 203)[4] = "-13.5";
    await setKv("config", { ...(await getConfig()), currentWeek: "2026-w15" });
    r = await runJob("refresh", { now: CT("2026-12-09T10:00:00-06:00") });
    check("Refresh lines reads the Friday board too", (await getWeek("2026-w15")).games.find((g) => g.espnId === "203").homeLine === -13.5, r.ran.refresh && r.ran.refresh.msg);
    // Picks open Wednesday 6 p.m., as usual.
    r = await runJob("open", { now: CT("2026-12-09T18:05:00-06:00") });
    check("Conference Champion Week opens Wednesday like any week", r.ran.open.ok && (await getWeek("2026-w15")).status === "open", r.ran.open.msg);
    // Friday night: the Friday games score from the Friday board.
    live[203] = { state: "post", completed: true, name: "STATUS_FINAL", away: 10, home: 30 };
    r = await runJob("scores", { now: CT("2026-12-11T21:30:00-06:00") });
    const res = (await getWeek("2026-w15")).results || {};
    check("Friday title games get their scores", res.e203 && res.e203.final && res.e203.home === 30, JSON.stringify(res.e203) + " " + (r.ran.scores && r.ran.scores.msg));
    // Clean up.
    await q("delete from weeks where id = '2026-w15'");
    await setKv("config", cfgKeep); await setKv("rankings", R0);
    slateGames.splice(0, slateGames.length, ...keepGames); evWeek = 11; delete live[203];
  }


  // ---- Bowl Pick 'em (item 3, Dec 8) ----
  {
    check("the bowl field has 36 games, half point lines, and no Celebration Bowl", BW_GAMES.length === 36 && BW_GAMES.every((g) => Math.abs(g.line % 1) === 0.5) && !BW_GAMES.some((g) => /Celebration/.test(g.name)) && new Set(BW_GAMES.map((g) => g.id)).size === 36);
    check("bowl kickoffs run Dec 15 to Jan 2 in order", BW_GAMES[0].name === "Salute to Veterans Bowl" && BW_GAMES.every((g, i) => i === 0 || Date.parse(BW_GAMES[i - 1].kick) <= Date.parse(g.kick)));
    let err = null; try { cleanBowls({ sel: Object.fromEntries(BW_GAMES.slice(0, 11).map((g) => [g.id, "a"])) }); } catch (e) { err = e.message; }
    check("an 11th bowl pick is refused", /10 bowls at most/.test(err || ""), err);
    err = null; try { cleanBowls({ sel: { b01: "a" }, lock: "b02" }); } catch (e) { err = e.message; }
    check("a field goal must sit on a picked bowl", /field goal/.test(err || ""), err);
    const G = BW_GAMES.slice(0, 3).map((g) => ({ ...g, line: -3.5 }));
    const res = { b01: { a: 10, h: 20 }, b02: { a: 20, h: 18 }, b03: { void: true } };
    const sc = bowlScore({ sel: { b01: "h", b02: "h", b03: "a" }, lock: "b01" }, G, res);
    check("a covering field goal scores 3, a miss 0, a void nothing", sc.pts === 3 && sc.w === 1 && sc.l === 1, JSON.stringify(sc));
    const rows = [{ player_id: "p1", data: { sel: { b01: "h" }, lock: "b01", tb: 30 } }, { player_id: "p2", data: { sel: { b01: "h", b02: "a" }, tb: 31 } }];
    const ch = bowlChampions({ games: G, res, tbId: "b01" }, rows, new Set(["p1", "p2"]));
    check("bowl champions: points first, then the tiebreaker miss", JSON.stringify(ch) === '["p1"]', JSON.stringify(ch));
    check("bowl champions wait until every bowl is decided", bowlChampions({ games: G, res: { b01: res.b01 }, tbId: "b01" }, rows, new Set(["p1"])) === null);
    check("the tiebreaker bowl has the best AP pair", bwTieId(BW_GAMES, { "USC": 12, "Ole Miss": 21, "Oregon": 17, "Houston": 18 }) === "b31");
    const rk = { power: { fpi: { teams: [{ team: "Tulsa", rating: 10 }, { team: "Kennesaw State", rating: -5 }, { team: "North Texas", rating: 1 }, { team: "Buffalo", rating: -2 }] } } };
    const bot = bwBot(BW_GAMES, rk, "b01");
    check("the Computer takes its biggest edges and kicks where the ratings agree", bot.sel.b01 === "h" && bot.sel.b02 === "a" && bot.lock === "b01" && bot.tb === 56, JSON.stringify(bot));
    await setKv("bowls", {});
    const cfg = await bowlCfg();
    const due = bowlsDue(cfg, Date.parse("2026-12-16T03:00:00Z"));
    check("only bowls 3.5 hours past kickoff wait for a final", Object.keys(due).join() === "20261215" && due["20261215"].map((g) => g.id).join() === "b01", JSON.stringify(Object.keys(due)));
    const fakeSb = async (d) => ({ games: d === "20261215" ? [{ away: { name: "Kennesaw State", score: 17 }, home: { name: "Tulsa", score: 31 }, completed: true, dead: false }] : [] });
    const jr = await bowlScoresJob(fakeSb, Date.parse("2026-12-16T03:00:00Z"));
    const kv = await getKv("bowls", {});
    check("the bowl job saves an ESPN final by team names", kv.res && kv.res.b01 && kv.res.b01.a === 17 && kv.res.b01.h === 31 && kv.res.b01.src === "espn", JSON.stringify(jr));
    kv.res.b02 = { a: 3, h: 7, src: "hand" }; await setKv("bowls", kv);
    const jr2 = await bowlScoresJob(async () => ({ games: [{ away: { name: "Buffalo", score: 40 }, home: { name: "North Texas", score: 0 }, completed: true }] }), Date.parse("2026-12-16T08:00:00Z"));
    check("a hand-entered bowl result is never overwritten", (await getKv("bowls", {})).res.b02.a === 3, JSON.stringify(jr2));
    await q("delete from kv where key = 'bowls'");
  }
  // ---- choose rule with fewer than 10 games ----
  const few = chooseGames([{ away: {}, home: {}, homeLine: 3.5, r: 3 }], (g, s) => (s === "home" ? g.r : null));
  check("short weeks still build", few.chosen.length === 1);
} catch (e) {
  check("test run", false, e.stack);
} finally {
  for (const r of results) console.log(r.join("  "));
}
