// End-to-end test: runs the site on an in-memory database and drives it in a headless browser.
// Run: npm test   (needs Playwright, which this workspace has preinstalled)
import { startServer } from "./server.mjs";
import { createRequire } from "node:module";
process.env.AW_NO_FILL = "1"; // Award Watch tests start with no winners (lib/awards.js AW_RES_FILL).
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const PORT = 3222;
const BASE = `http://localhost:${PORT}`;
const { server, pg } = await startServer(PORT);
// The playoff bracket stays hidden until its own tests, so the older GroupMe and Picks tests see the league as before.
await pg.query("create table if not exists kv (key text primary key, value jsonb not null)");
await pg.query(`insert into kv (key, value) values ('bracket', '{"off":true}'::jsonb) on conflict (key) do update set value = excluded.value`);
await pg.query(`insert into kv (key, value) values ('armynavy', '{"off":true}'::jsonb) on conflict (key) do update set value = excluded.value`);
await pg.query(`insert into kv (key, value) values ('bowls', '{"off":true}'::jsonb) on conflict (key) do update set value = excluded.value`);
const results = [];
const check = (name, ok, extra = "") => { results.push([ok ? "PASS" : "FAIL", name, extra]); if (!ok) process.exitCode = 1; };

const inAWeek = new Date(Date.now() + 2 * 86400e3);
const iso = (d) => d.toISOString();
const slate = {
  id: "2026-w10", season: 2026, week: 10, deadline: iso(inAWeek),
  games: [
    ["g1", "Florida", 17, "Georgia", 3, -10.5], ["g2", "LSU", 15, "Alabama", 10, -3.5], ["g3", "Texas", 11, "Ole Miss", 12, -2.5],
    ["g4", "Utah", 6, "BYU", 8, 1.5], ["g5", "Miami", 1, "Louisville", 99, 7.5],
  ].map(([id, a, ar, h, hr, l], i) => ({ id, slot: i + 1, away: a, awayRank: ar, home: h, homeRank: hr, homeLine: l, kickoff: iso(new Date(inAWeek.getTime() + 3600e3)), neutral: false, modelLine: l - 1, modelSource: "VSiN" })),
};

const browser = await chromium.launch();
const errors = [];
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route(/fonts\.(googleapis|gstatic)/, (r) => r.abort());
  return p;
}
// First login walk-on: Welcome, Jersey, Rules. Pass skip to skip the rules cards.
async function walkOn(p, name, emoji, c1, c2, skip) {
  await p.waitForSelector("#welcomeCard:not([hidden])");
  await p.click("#onbGo");
  await p.waitForSelector("#setupForm:not([hidden])");
  await p.fill("#setupName", name);
  await p.click("#setupCustom summary");
  await pickLook(p, "setup", emoji, c1, c2);
  await p.click("#setupForm button[type=submit]");
  await p.waitForSelector("#rulesCard:not([hidden])");
  if (skip) await p.click("#rulesSkip");
  else for (let i = 0; i < 3; i++) { await p.click("#rulesNext"); await p.waitForTimeout(150); }
}
async function pickLook(p, pre, emoji, c1, c2) {
  await p.click(`[data-pick="${pre}:emoji"][data-val="${emoji}"]`);
  await p.click(`[data-pick="${pre}:c1"][aria-label="${c1}"]`);
  await p.click(`[data-pick="${pre}:c2"][aria-label="${c2}"]`);
}

try {
  // ---- commissioner first run ----
  const c = await newPage();
  await c.goto(BASE);
  await c.waitForSelector("#firstForm:not([hidden])");
  check("first visit shows league setup", true);
  await c.fill("#fsCode", "WRONG"); await c.fill("#fsPhone", "2145550100"); await c.fill("#fsPin1", "135790"); await c.fill("#fsPin2", "135790");
  await c.click("#firstForm button[type=submit]"); await c.waitForTimeout(300);
  check("wrong setup code refused", (await c.textContent("#firstErr")).includes("not right"));
  await c.fill("#fsCode", process.env.SETUP_CODE);
  await c.click("#firstForm button[type=submit]");
  await c.waitForSelector("#welcomeCard:not([hidden])");
  check("first login opens on the welcome card", (await c.textContent("#welcomeCard")).includes("You made the roster") && !(await c.isVisible("#setupForm")));
  await c.screenshot({ path: "dev/test-welcome.png" });
  await c.click("#onbGo");
  await c.waitForSelector("#setupForm:not([hidden])");
  const pre = await c.evaluate(() => ({ prev: document.querySelector("#setupPrev").textContent, pressed: ["emoji", "c1", "c2"].filter((k) => document.querySelector(`#setupLook [data-pick="setup:${k}"][aria-pressed="true"]`)).length, custom: document.querySelector("#setupCustom").open, pin: !!document.querySelector("#setupPin1") }));
  check("the jersey comes pre-filled with an emoji and two colors", pre.pressed === 3 && pre.prev.includes("#1") && !pre.custom && !pre.pin, JSON.stringify(pre));
  const look1 = await c.evaluate(() => document.querySelector("#setupPrev .ptag").getAttribute("style"));
  let shuffled = false; for (let i = 0; i < 5 && !shuffled; i++) { await c.click("#onbShuffle"); shuffled = (await c.evaluate(() => document.querySelector("#setupPrev .ptag").getAttribute("style"))) !== look1; }
  check("Shuffle changes the look", shuffled);
  const cust = await c.evaluate(() => { const a = document.querySelector("#onbShuffle").getBoundingClientRect(), b = document.querySelector("#setupCustom summary").getBoundingClientRect(); return { w: Math.round(b.width - a.width), h: Math.round(b.height - a.height), bg: getComputedStyle(document.querySelector("#setupCustom summary")).backgroundColor } });
  check("Pick my own is a full size gold button like Shuffle", Math.abs(cust.w) <= 2 && Math.abs(cust.h) <= 4 && cust.bg === "rgb(255, 209, 0)", JSON.stringify(cust));
  await c.click("#setupForm button[type=submit]");
  check("the jersey needs only a name", (await c.textContent("#setupErr")).includes("display name") && (await c.isVisible("#setupForm")));
  await c.fill("#setupName", "Tator");
  await c.screenshot({ path: "dev/test-jersey.png" });
  await c.click("#setupForm button[type=submit]");
  await c.waitForSelector("#rulesCard:not([hidden])");
  check("the rules cards come after the jersey", (await c.locator(".rcard").count()) === 3 && (await c.textContent("#rulesNext")) === "Next");
  await c.screenshot({ path: "dev/test-rules.png" });
  await c.reload(); await c.waitForSelector("#app:not([hidden])");
  check("a reload during the rules lands in the app, with the jersey saved", (await c.evaluate(() => window.tpRecap.state.names[window.tpRecap.state.uid])) === "Tator");
  await c.evaluate(() => (location.hash = "#picks"));
  check("commissioner reaches the app", await c.isVisible("#commishTab"));
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(200);
  check("automation panel flags the missing CRON_SECRET", (await c.textContent("#v-commish")).includes("CRON_SECRET is not set"));

  // ---- load slate, add a player ----
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(200);
  await c.click("details.manual summary");
  await c.fill("#slateJson", JSON.stringify(slate));
  await c.click("#slateForm button[type=submit]"); await c.waitForTimeout(400);
  check("slate loads as draft", (await c.textContent("#v-commish")).includes("This week · Week 10") && (await c.textContent("#v-commish h2 .pill")) === "Draft");
  await c.click('[data-act="open"]'); await c.waitForTimeout(400);
  check("picks open", (await c.textContent("#statusBadge")).toLowerCase().includes("picks open"));
  check("the Picks are live alert shows when picks open", (await c.textContent("#reveal.live")).includes("Picks are live!"));
  await c.evaluate(() => document.querySelector("#reveal").remove());
  {
    const post = (body) => c.evaluate((b) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), body);
    const get = () => c.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => s.rankings));
    const before = await get();
    const r = await post({ action: "importRankings", data: { power: { sp: { asOf: "Nov 1, 2026", teams: [{ rank: 1, team: "Georgia", rating: 28.1 }] } } }, snapshotWeek: "2026-w10" });
    const after = await get();
    check("ratings-only paste merges and keeps the polls", r.ok && r.merged.join() === "sp" && after.power.sp.asOf === "Nov 1, 2026" && JSON.stringify(after.ap) === JSON.stringify(before.ap) && JSON.stringify(after.power.vsin) === JSON.stringify(before.power.vsin), JSON.stringify(r));
    await post({ action: "importRankings", data: { power: { sp: before.power.sp } } });
  }
  check("commish sections fold", (await c.locator('#v-commish details[data-sec]').count()) >= 5);
  await c.click('[data-csec="0"]'); await c.waitForTimeout(100);
  check("collapse all shuts every section", (await c.locator('#v-commish details[data-sec][open]').count()) === 0);
  await c.click('[data-csec="1"]'); await c.waitForTimeout(100);
  check("expand all opens every section", (await c.locator('#v-commish details[data-sec]:not([data-noall]):not([open])').count()) === 0);
  check("expand all skips Setup and one-time tools", (await c.locator('#v-commish details[data-sec="tools"]:not([open])').count()) === 1);
  {
    const auto = await c.textContent('[data-sec="auto"]'), tools = await c.textContent('[data-sec="tools"]');
    check("one-time jobs live in Setup and one-time tools, not Automation", (await c.locator('[data-sec="auto"] [data-job="gamelog"], [data-sec="auto"] [data-job="lines"]').count()) === 0 && (await c.locator('[data-sec="tools"] [data-job="gamelog"], [data-sec="tools"] [data-job="lines"]').count()) === 2 && auto.length > 0 && tools.length > 0);
    check("Automation has no second Open picks or Pull scores button", (await c.locator('[data-sec="auto"] [data-job="open"], [data-sec="auto"] [data-job="scores"]').count()) === 0);
    check("set-once settings sit in Setup and one-time tools", (await c.locator('[data-sec="tools"] #liveChk, [data-sec="tools"] #ovTeam, [data-sec="tools"] #nameInput, [data-sec="tools"] #slateForm').count()) === 4);
    {
      await c.evaluate(() => { const d = document.querySelector('[data-sec="tools"]'); if (d) d.open = true; });
      await c.click('[data-sec="tools"] [data-act="pollchk"]'); await c.waitForTimeout(400);
      const pc = await c.textContent('[data-sec="tools"]');
      check("Check past slates answers under the button", /No final weeks yet|Week \d+/.test(pc.slice(pc.indexOf("AP or CFP ranks"))), pc.slice(pc.indexOf("AP or CFP ranks"), pc.indexOf("AP or CFP ranks") + 400));
    }
  check("Commish keeps the the Computer section but has no switch or Save inputs", (await c.locator('#v-commish [data-sec="robo"]').count()) === 1 && (await c.locator('#roboChk, [data-act="roboFill"]').count()) === 0);
  }
  await c.click(".mbadd summary");
  await c.fill("#apName", "Mike"); await c.fill("#apPhone", "(214) 555-0123");
  await c.click("#addPlayerForm button[type=submit]"); await c.waitForTimeout(400);
  const pin = (await c.textContent(".bigpin")).trim();
  check("new player PIN shows once", /^\d{6}$/.test(pin), pin);
  await c.click('[data-dact="hidepin"]');

  // ---- player: lockout, then login ----
  const m = await newPage();
  await m.goto(BASE);
  await m.waitForSelector("#loginForm:not([hidden])");
  await m.fill("#loginPhone", "2145550123");
  for (let i = 0; i < 10; i++) { await m.fill("#loginPin", "000000"); await m.click("#loginBtn"); await m.waitForTimeout(120); }
  check("10 wrong PINs pause the login", (await m.textContent("#loginErr")).includes("15 minutes"));
  await m.fill("#loginPin", pin); await m.click("#loginBtn"); await m.waitForTimeout(300);
  check("right PIN still paused", (await m.textContent("#loginErr")).includes("Try again in"));
  await c.evaluate(() => (location.hash = "#commish")); await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  check("commissioner sees the pause", (await c.textContent("#v-commish")).includes("Paused"));
  const mikeRow = c.locator(".mbitem", { hasText: "Mike" });
  await mikeRow.locator(".mbrow").click();
  await mikeRow.locator('[data-dact="reset"]').click(); await c.waitForTimeout(400);
  const pin2 = (await c.textContent(".bigpin")).trim();
  await c.click('[data-dact="hidepin"]');
  await m.fill("#loginPin", pin2); await m.click("#loginBtn");
  await m.evaluate(() => (location.hash = "#survivor"));
  await walkOn(m, "Mike T.", "🤠", "Maroon", "White");
  await m.waitForSelector("#app:not([hidden])");
  check("player finishes first login", !(await m.isVisible("#commishTab")));
  check("Make my picks lands on Picks", (await m.evaluate(() => location.hash)) === "#picks");
  await m.waitForTimeout(300);
  const rk0 = await m.textContent("#rookie");
  check("a rookie sees the first sheet steps at the top", rk0.includes("Your first sheet") && rk0.includes("0 of 5") && (await m.evaluate(() => document.querySelector("#v-picks").firstElementChild.id)) === "rookie", rk0);
  check("a rookie gets no Picks are live pop-up", !(await m.isVisible("#reveal")));
  check("a rookie gets no recap banner", await m.evaluate(() => { const { state, render } = window.tpRecap; render(); return !document.querySelector("#v-picks .recapban, #v-picks [data-recapban]") && !/recap is in/i.test(document.querySelector("#v-picks").textContent) }));
  await m.screenshot({ path: "dev/test-rookie.png", fullPage: false });
  await m.evaluate(() => { const { state } = window.tpRecap; state.isOwner = false; });
  await m.evaluate(() => { const { state, revealLive } = window.tpRecap; state.pickedIn = [state.uid]; revealLive(); });
  await m.waitForSelector("#reveal.live");
  check("a picker past the rookie sheet sees the Picks are live alert", (await m.textContent("#reveal.live")).includes("lines are final"));
  await m.waitForTimeout(1000); await m.screenshot({ path: "dev/test-live.png" });
  await m.click("[data-rvgo]"); await m.waitForTimeout(100);
  check("Make my picks closes the alert and goes to Picks", !(await m.isVisible("#reveal")) && (await m.evaluate(() => location.hash)) === "#picks");
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  check("the alert shows once a week", !(await m.isVisible("#reveal")));
  await m.evaluate(() => { const { state, revealLive } = window.tpRecap; localStorage.removeItem("tp-seen-live-" + state.uid); state.sheetsIn = [state.uid]; state.pickedIn = [state.uid]; revealLive(); });
  check("the alert skips a picker whose sheet is in", !(await m.isVisible("#reveal")));
  await m.evaluate(() => { const { state, render } = window.tpRecap; localStorage.removeItem("tp-seen-live-" + state.uid); state.sheetsIn = []; state.pickedIn = []; render(); });

  // ---- picks with warnings, then complete ----
  const sides = m.locator(".side:not([disabled])");
  const saveCls = async () => { const b = m.locator("#saveBtn"); return { cls: await b.getAttribute("class"), text: await b.textContent(), off: await b.isDisabled() } };
  const save0 = await saveCls();
  check("an open week with no saved sheet shows the Picks dot", ((await m.getAttribute("#picksTab", "class")) || "").includes("hot"));
  check("Save stays plain with nothing to save", !/unsaved|\bsaved/.test(save0.cls) && save0.text === "Save picks" && save0.off, JSON.stringify(save0));
  await sides.nth(0).click(); await sides.nth(3).click();
  const save1 = await saveCls();
  check("a change turns Save red", /unsaved/.test(save1.cls) && !save1.off, JSON.stringify(save1));
  await m.click("#saveBtn"); await m.waitForTimeout(200);
  check("incomplete sheet warns", (await m.textContent(".warn")).includes("no pick"));
  await m.click("#warnBack");
  await sides.nth(4).click(); await sides.nth(7).click(); await sides.nth(8).click();
  await m.locator(".flagbtn").nth(1).click();
  await m.fill("#tbInput", "51");
  await m.selectOption("#survSel", "g1|home");
  check("survivor conflict warns", (await m.locator("#survPanel .conflict").count()) === 1);
  await m.selectOption("#survSel", "g5|away");
  check("rookie steps tick as the sheet fills", (await m.locator("#rookie li.ok").count()) >= 3, await m.textContent("#rookie"));
  await m.click("#saveBtn"); await m.waitForTimeout(500);
  check("complete sheet saves", (await m.textContent(".phist summary")).includes("last saved"));
  check("the first save shows You're on the roster with the Redshirt class", (await m.textContent("#reveal.roster")).includes("Redshirt Class of 2026"));
  await m.waitForTimeout(800); await m.screenshot({ path: "dev/test-roster.png" });
  await m.click("#reveal [data-rvclose]");
  check("the rookie steps leave after the first save", !(await m.isVisible("#rookie")));
  const save2 = await saveCls();
  check("a saved sheet clears the Picks dot", !((await m.getAttribute("#picksTab", "class")) || "").includes("hot"));
  check("a saved sheet turns Save green", /(^| )saved/.test(save2.cls) && !/unsaved/.test(save2.cls) && save2.text === "Saved" && save2.off, JSON.stringify(save2));
  await m.fill("#tbInput", "52");
  check("a tiebreaker change turns Save red again", /unsaved/.test((await saveCls()).cls));
  await m.fill("#tbInput", "51");
  await m.click("#saveBtn"); await m.waitForTimeout(500);
  const save3 = await saveCls();
  check("a second save turns Save green", /(^| )saved/.test(save3.cls) && save3.text === "Saved", JSON.stringify(save3));
  const before = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("picks hidden from others before the lock", !before.reveals["2026-w10"]);
  const ss = Object.values((before.sheetStatus || {})["2026-w10"] || {});
  check("commissioner gets sheet status without sides", ss.length === 1 && ss[0].games.length === 5 && ss[0].flag && ss[0].tb && ss[0].surv && !/"(home|away)"/.test(JSON.stringify(before.sheetStatus)), JSON.stringify(before.sheetStatus));
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  const cm = await c.textContent("#v-commish");
  check("League members shows who is in and who is complete", cm.includes("Week 10 sheets") && cm.includes("Not in 1") && cm.includes("Missing parts 0") && cm.includes("Complete 1") && cm.includes("No sheet"), cm.slice(cm.indexOf("League members"), cm.indexOf("League members") + 400));
  // The commissioner saves a partial sheet: two picks, no field goal, no tiebreaker.
  await c.evaluate(() => (location.hash = "#picks")); await c.waitForTimeout(300);
  const cs = c.locator(".side:not([disabled])");
  await cs.nth(0).click(); await cs.nth(2).click();
  await c.click("#saveBtn"); await c.waitForTimeout(200);
  if (await c.isVisible("#warnSave")) { await c.click("#warnSave"); await c.waitForTimeout(400); }
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  const cm2 = await c.textContent("#v-commish");
  check("partial sheet lists what is missing", cm2.includes("Missing parts 1") && cm2.includes("2 of 5 picks, no field goal, no tiebreaker"), cm2.slice(cm2.indexOf("League members"), cm2.indexOf("League members") + 500));
  // ---- League members table ----
  await c.evaluate(() => { const d = document.querySelector('details[data-sec="members"]'); d.open = true });
  const whoFirst = await c.textContent(".mbitem:first-child .mbwho");
  check("the table puts pickers who need attention first", whoFirst.includes("(you)"), whoFirst);
  await c.click('[data-mbf="done"]');
  check("a chip filters the table", (await c.locator(".mbitem").count()) === 1 && (await c.textContent(".mbitem")).includes("Mike"));
  await c.evaluate(() => (location.hash = "#rules")); await c.waitForTimeout(100); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(200);
  check("the filter survives a redraw", (await c.locator(".mbitem").count()) === 1 && (await c.getAttribute('[data-mbf="done"]', "aria-pressed")) === "true");
  await c.click('[data-mbf="removed"]');
  check("an empty filter says so", (await c.textContent("#mbBox")).includes("No pickers here."));
  await c.fill("#mbQ", "0123");
  check("search finds a picker by phone across every filter", (await c.locator(".mbitem").count()) === 1 && (await c.isVisible("#mbQ")) && (await c.evaluate(() => document.activeElement.id)) === "mbQ");
  await c.fill("#mbQ", "");
  await c.click('[data-mbf="all"]');
  check("All shows the active pickers", (await c.locator(".mbitem").count()) === 2);
  const mikeOpen = c.locator(".mbitem", { hasText: "Mike" });
  check("a closed row hides the buttons", (await mikeOpen.locator('[data-dact="reset"]').count()) === 0);
  await mikeOpen.locator(".mbrow").click();
  check("an open row has the text link, Reset PIN, and Remove", (await mikeOpen.locator('a[href="sms:+12145550123"]').count()) === 1 && (await mikeOpen.locator('[data-dact="reset"]').count()) === 1 && (await mikeOpen.locator('[data-dact="remove"]').count()) === 1);
  check("the open row shows the full sheet line", (await mikeOpen.textContent()).includes("Week 10: Complete"));
  check("the table adds no sideways scroll on a phone", (await c.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await mikeOpen.locator(".mbrow").click();

  // ---- commissioner locks early, then unlocks ----
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  await c.click('[data-act="lock"]'); await c.waitForTimeout(150);
  check("lock asks for a second tap", (await c.textContent('[data-act="lock"]')).includes("Tap again"));
  await c.click('[data-act="lock"]'); await c.waitForTimeout(500);
  const lockedSave = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ weekId: "2026-w10", sel: { g1: "home" } }) }).then((r) => r.status));
  check("early lock refuses saves", lockedSave === 423, String(lockedSave));
  const afterLock = await m.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("early lock shows everyone's picks", !!afterLock.reveals["2026-w10"]);
  await c.waitForSelector('[data-act="unlock"]');
  await c.fill("#unlockAt", await c.evaluate(() => { const d = new Date(Date.now() + 3 * 3600e3); const z = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`; }));
  await c.click('[data-act="unlock"]'); await c.waitForTimeout(500);
  const afterUnlock = await m.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("unlock hides picks again", !afterUnlock.reveals["2026-w10"]);
  const reSave = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ weekId: "2026-w10", sel: { g1: "away", g2: "home", g3: "home", g4: "away", g5: "away" }, lock: "g2", tb: 51, surv: { g: "g5", s: "away" }, abbr: {} }) }).then((r) => r.status));
  check("players can save again after unlock", reSave === 200, String(reSave));
  const logNow = afterUnlock.log.map((l) => l.action);
  check("lock and unlock are in the commissioner log", logNow.includes("Locked picks early") && logNow.includes("Unlocked picks"));

  check("Scoreboard tab hides while picks are open", await m.$eval("#sbTab", (e) => e.hidden));
  // ---- move the deadline into the past: the server must refuse saves ----
  const past = iso(new Date(Date.now() - 60e3));
  await pg.query("update weeks set data = jsonb_set(data, '{deadline}', to_jsonb($1::text)) where id = '2026-w10'", [past]);
  const refused = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ weekId: "2026-w10", sel: { g1: "home" } }) }).then((r) => r.status));
  check("server refuses a save after the deadline", refused === 423, String(refused));
  // ---- Enter sheet: the commissioner enters a picker's sheet after the lock (Nov 21) ----
  {
    await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
    await c.evaluate(() => { const d = document.querySelector('#v-commish details[data-sec="members"], #v-commish details:has(#mbBox)'); if (d) d.open = true; });
    const row = c.locator(".mbitem", { hasText: "Mike" });
    await row.locator(".mbrow").click(); await c.waitForTimeout(100);
    await row.locator('[data-dact="enter"]').click(); await c.waitForTimeout(100);
    check("Enter sheet opens a form that says it is a late sheet", (await row.locator("#enterForm").textContent()).includes("late sheet"));
    await c.fill("#enNames", "Florida, Alabama Crimson Tide FG, Ole Miss Rebels\nUtah Utes and Miami, Nowhere State");
    await row.locator("[data-enfill]").click(); await c.waitForTimeout(100);
    const msg = await row.locator("#enterForm").textContent();
    check("Fill matches team names to slate sides, sets the field goal, and lists misses", msg.includes("Matched 5 picks, field goal set") && msg.includes("No slate team for: Nowhere State") && (await row.locator(".ensel").count()) === 5, msg);
    const clash = await c.evaluate(() => { const w = window.tpRecap.state.weeks["2026-w10"]; return JSON.stringify(window.tpEnter.enMatch("Georgia, Florida", w)); });
    check("Fill flags both sides of one game", clash.includes('"clash":["Florida at Georgia"]') && clash.includes('"g1":"away"'), clash);
    await c.fill("#enTb", "51");
    await c.selectOption("#enSurv", "g5|away");
    await row.locator('#enterForm button[type="submit"]').click(); await c.waitForTimeout(500);
    const pk = (await pg.query("select p.data from picks p join players u on u.id = p.player_id where p.week_id = '2026-w10' and u.name like 'Mike%'")).rows[0].data;
    check("the late sheet saves with sides, field goal, tiebreaker, survivor, and a late mark", JSON.stringify(pk.sel) === JSON.stringify({ g1: "away", g2: "home", g3: "home", g4: "away", g5: "away" }) && pk.lock === "g2" && pk.tb === 51 && pk.surv && pk.surv.g === "g5" && pk.late === true && pk.by === "commish", JSON.stringify(pk));
    const st2 = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
    check("the public log names the late sheet", st2.log.some((l) => l.action === "Entered a late sheet" && l.detail.includes("after the lock")));
    const self = await c.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "enterSheet", id: window.tpRecap.state.uid, weekId: "2026-w10", sel: { g1: "home" } }) }).then((r) => r.status));
    check("Enter sheet refuses the commissioner's own sheet", self === 400, String(self));
    const still = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ weekId: "2026-w10", sel: { g1: "home" } }) }).then((r) => r.status));
    check("a picker still cannot save after the lock", still === 423, String(still));
  }
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  check("week shows locked", (await m.textContent("#statusBadge")).toLowerCase().includes("locked"));
  check("picks revealed after the lock", (await m.locator(".cbar").count()) > 0);
  check("The Computer shows in the pick lists after the lock", (await m.locator(".whocols .wn.bot, .whocols .wcp[aria-label='The Computer']").count()) === 5);
  check("The Computer model line hides after the lock", (await m.locator(".game .model").count()) === 0);
  const order = await m.evaluate(() => [...document.querySelectorAll("#v-picks .game")].map((e) => e.id));
  check("same kickoff: better AP game first", order.join() === "g-g4,g-g1,g-g3,g-g2,g-g5", order.join());
  const live = await m.evaluate(() => {
    const { gameClock, coverOdds, coverTier } = window.tpLive;
    const g = { homeLine: -3.5 };
    const r = (h, a, period, dclock, status) => ({ home: h, away: a, period, dclock, clock: dclock ? +dclock.split(":")[0] * 60 + +dclock.split(":")[1] : null, status: status || "", final: false, void: false });
    return {
      q3: gameClock(r(14, 7, 3, "8:42")).label,
      half: gameClock(r(14, 7, 2, "0:00", "Halftime")).label,
      ot: gameClock(r(21, 21, 5, "0:00")).label,
      late: coverTier(coverOdds(g, r(31, 10, 4, "2:00"), "home"))[1],
      lost: coverTier(coverOdds(g, r(10, 31, 4, "2:00"), "home"))[1],
      early: coverTier(coverOdds(g, r(3, 0, 1, "12:00"), "home"))[1],
      oldText: gameClock({ home: 17, away: 17, status: "10:00 - 3rd", final: false }).label,
      oldText2: gameClock({ home: 17, away: 17, status: "3rd 4:12", final: false }).label,
      oldTier: coverTier(coverOdds({ homeLine: -3.5 }, { home: 27, away: 0, status: "7:54 - 3rd", final: false }, "home"))[1],
      grows: coverOdds(g, r(14, 7, 4, "1:00"), "home") > coverOdds(g, r(14, 7, 2, "10:00"), "home"),
    };
  });
  check("clock labels read Q3 · 8:42, Halftime, OT", live.q3 === "Q3 · 8:42" && live.half === "Halftime" && live.ot === "OT", JSON.stringify(live));
  check("status text alone still gives the clock and a tier", live.oldText === "Q3 · 10:00" && live.oldText2 === "Q3 · 4:12" && live.oldTier === "safe", JSON.stringify(live));
  check("cover tiers: safe late lead, red late deficit, toss up early", live.late === "safe" && live.lost === "red" && live.early === "toss" && live.grows, JSON.stringify(live));

  // ---- Scoreboard tab (item 48) ----
  {
    const wk = (await pg.query("select data from weeks where id = '2026-w10'")).rows[0].data;
    const keep = JSON.stringify(wk.results || {});
    const ids = wk.games.map((g) => g.id);
    const lr = (h, a, period, dclock, fin) => ({ home: h, away: a, period, dclock, clock: dclock ? +dclock.split(":")[0] * 60 + +dclock.split(":")[1] : null, status: "", final: !!fin, void: false, src: "auto", at: iso(new Date()) });
    const res = { [ids[0]]: lr(24, 10, 4, "0:00", true), [ids[1]]: lr(14, 13, 3, "6:10") };
    await pg.query("update weeks set data = jsonb_set(jsonb_set(data, '{results}', $1::jsonb), '{scoresAt}', to_jsonb($2::text)) where id = '2026-w10'", [JSON.stringify(res), iso(new Date())]);
    const bg = (id, an, ar, as, hn, hr, hs, s, p, dc, l) => ({ id, k: iso(new Date()), s, c: s === "post", p, dc, tx: s === "post" ? "Final" : "", a: { n: an, r: ar, sc: as }, h: { n: hn, r: hr, sc: hs }, l, t: 50, ns: false });
    const board = { day: "20261107", at: iso(new Date()), games: [bg("x1", "Duke", null, 14, "NC State", null, 3, "in", 2, "12:04", -3), bg("x2", "Texas", 7, 7, "Missouri", 18, 10, "in", 2, "5:20", 3.5), bg("x3", "Tulsa", null, 24, "Tulane", null, 21, "post", 4, "0:00", 3), bg("x4", "Arkansas", null, null, "Auburn", null, null, "pre", 0, "", -6.5)] };
    await pg.query("insert into kv (key, value) values ('dayBoard', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(board)]);
    await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
    check("Scoreboard tab shows after the lock, first in the bar, with the live dot", await m.evaluate(() => { const t = document.querySelector("#sbTab"); return !t.hidden && t.classList.contains("hot") && t.parentNode.firstElementChild === t; }));
    await m.evaluate(() => (location.hash = "#scoreboard")); await m.waitForSelector("#v-scoreboard .sbt");
    const ours = await m.evaluate(() => [...document.querySelectorAll("#v-scoreboard .sbt")].map((b) => b.className + "|" + b.dataset.sbt));
    check("Our 10 shows every slate game, live first, finals last", ours.length === ids.length && /\bin\b/.test(ours[0]) && /\bpost\b/.test(ours[ours.length - 1]), ours.join(" / "));
    check("your picks get the gold edge and the You line", (await m.locator("#v-scoreboard .sbt.mine").count()) > 0 && (await m.locator("#v-scoreboard .sbm").count()) === ids.length);
    await m.click('[data-sbf="all"]'); await m.waitForFunction(() => document.querySelectorAll("#v-scoreboard .sbt").length > 5, null, { timeout: 5000 });
    const allB = await m.evaluate(() => [...document.querySelectorAll("#v-scoreboard .sbt")].map((b) => b.dataset.sbt + "|" + b.querySelector(".sbf").textContent.trim()));
    check("All FBS adds ESPN's other games from the day board", allB.length === ids.length + 4, allB.join(" / "));
    check("other games show who is covering from ESPN's line", allB.some((x) => x.startsWith("b:x1|") && /covering/.test(x)) && allB.some((x) => x.startsWith("b:x3|") && /Push/.test(x)), allB.join(" / "));
    await m.click('[data-sbf="top"]'); await m.waitForTimeout(150);
    const topB = await m.evaluate(() => [...document.querySelectorAll("#v-scoreboard .sbt")].map((b) => b.dataset.sbt));
    check("filter buttons show no game counts", await m.evaluate(() => [...document.querySelectorAll("#v-scoreboard [data-sbf]")].map((b) => b.textContent.trim()).join("|") === "Our 10|Top 25|All FBS"));
    check("Top 25 keeps ranked games and our games", topB.includes("b:x2") && !topB.includes("b:x1") && topB.filter((k) => k.startsWith("s:")).length === ids.length, topB.join());
    await m.click('[data-sbf="ours"]'); await m.waitForTimeout(150);
    const w390 = await m.evaluate(() => document.documentElement.scrollWidth);
    check("the tile grid fits a phone with no side scroll", w390 <= 400, String(w390));
    await m.evaluate(() => window.scrollTo(0, 0)); await m.screenshot({ path: "dev/test-board.png", fullPage: false });
    await m.click(`[data-sbt="s:${ids[1]}"]`); await m.waitForTimeout(400);
    check("tapping one of our games jumps to it on Picks", await m.evaluate(() => location.hash === "#picks"));
    await m.evaluate(() => (location.hash = "#scoreboard")); await m.waitForSelector("#v-scoreboard .sbt"); await m.click('[data-sbf="all"]'); await m.waitForSelector('[data-sbt="b:x2"]');
    await m.click('[data-sbt="b:x2"]'); await m.waitForTimeout(400);
    check("tapping another game opens the Matchup", await m.evaluate(() => location.hash === "#rankings" && !!document.querySelector("#v-rankings .mubackp, #v-rankings select#muA, #v-rankings [id^=mu]")));
    await m.evaluate(() => (location.hash = "#picks"));
    await pg.query("update weeks set data = jsonb_set(data, '{results}', $1::jsonb) where id = '2026-w10'", [keep]);
    await m.reload(); await m.waitForSelector("#app:not([hidden])");
  }

  // ---- scores and final ----
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  check("a locked week shows Pull scores now in This week", (await c.locator('[data-sec="week"] [data-act="run"][data-job="scores"]').count()) === 1);
  await c.click('[data-sec="week"] [data-act="run"][data-job="scores"]');
  await c.waitForFunction(() => document.querySelector("#v-commish").textContent.includes("Pull scores failed"), null, { timeout: 30000 });
  check("a failed ESPN pull shows as a flag", true);
  await c.evaluate(() => window.scrollTo(0, 0)); await c.screenshot({ path: "dev/test-auto.png", fullPage: false });
  const scores = { g1: [20, 31], g2: [24, 27], g3: [17, 21], g4: [28, 24], g5: [35, 20] };
  for (const [g, [a, h]] of Object.entries(scores)) {
    await c.fill(`#ra-${g}`, String(a)); await c.fill(`#rh-${g}`, String(h)); await c.selectOption(`#rf-${g}`, "final");
  }
  await c.click('[data-act="scores"]'); await c.waitForTimeout(400);
  await c.click('[data-act="final"]'); await c.waitForTimeout(400);
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  const tags = await m.$$eval("#v-picks .side .cv", (e) => e.map((x) => x.textContent + "|" + x.className));
  check("a final week opens as a sealed sheet with one card per pick", (await m.locator("#reveal.sealed .seal").count()) === 5, await m.locator("#reveal").textContent().catch(() => "none"));
  const fgSeal = await m.evaluate(() => { const b = document.querySelector("#reveal .seal.fg"); return b ? { last: b === [...document.querySelectorAll("#reveal .seal")].pop(), off: b.disabled } : null; });
  check("the field goal card is last and waits for the rest", !fgSeal || (fgSeal.last && fgSeal.off), JSON.stringify(fgSeal));
  await m.waitForTimeout(900); await m.screenshot({ path: "dev/test-sealed.png" });
  await m.click("#reveal .seal:not(.fg)"); await m.waitForTimeout(100);
  check("tapping a card flips it to the result", (await m.locator("#reveal .seal.flipped").count()) === 1 && /Covered|Missed/.test(await m.textContent("#reveal .seal.flipped")));
  await m.click("[data-sealall]"); await m.waitForTimeout(1100);
  const sealEnd = await m.evaluate(() => ({ n: document.querySelectorAll("#reveal .seal.flipped").length, sum: document.querySelector("#sealSum").textContent, cls: document.querySelector("#reveal").className, head: document.querySelector("#sealHead").textContent }));
  check("Flip all turns every card and shows the week total", sealEnd.n === 5 && /Week 10: \d+ points?, \d+-\d+\./.test(sealEnd.sum), JSON.stringify(sealEnd));
  check("the field goal gets its own moment", !fgSeal || (/fggood|fgno/.test(sealEnd.cls) && /It\u2019s good! \+3|No good\./.test(sealEnd.head)), JSON.stringify(sealEnd));
  await m.screenshot({ path: "dev/test-reveal.png" });
  await m.click("[data-rvclose]");
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  check("result reveal fires once on this device", (await m.locator("#reveal").count()) === 0);
  await m.screenshot({ path: "dev/test-badges.png" });
  check("cover badges read from your side", tags.length === 5 && tags.every((t) => t === "You covered|cv good" || t === "Beat you|cv bad"), tags.join());
  const bb = await m.evaluate(() => { const { state, curWeek, currentWeekId, weekPlayers, coverSide, margin } = window.tpRecap; const w = curWeek(), d = weekPlayers(currentWeekId())[state.uid] || {}, rs = w.results || {}; let want = 0, ok = true;
    for (const g of w.games) { const r = rs[g.id], c = coverSide(g, r), pk = (d.sel || {})[g.id]; const card = document.getElementById("g-" + g.id); const has = !!(card && card.querySelector(".res .bb"));
      const exp = !!(c && pk && pk !== c && Math.abs(margin(g, r)) <= 1.5); if (exp) want++; if (has !== exp) ok = false; }
    return { ok, want, tags: [...document.querySelectorAll("#v-picks .res .bb")].map((x) => x.textContent) }; });
  check("bad beat tags mark only picks that missed by 1.5 or less", bb.ok, JSON.stringify(bb));
  check("recap banner shows on Picks after a final week", (await m.locator(".recapban, .cdrecap").count()) === 1);
  await m.click(".recapban, .cdrecap"); await m.waitForTimeout(300);
  const rc = await m.textContent("#v-recap");
  check("recap shows the week and its winner", rc.includes("Week 10 recap") && rc.includes("Won the week"), rc.slice(0, 200));
  check("recap has fun facts", (await m.locator(".rccard").count()) >= 4, String(await m.locator(".rccard").count()));
  check("recap never shows undefined or NaN", !/undefined|NaN/.test(rc), rc);
  const rw = await m.evaluate(() => document.documentElement.scrollWidth);
  check("recap has no sideways scroll on a phone", rw <= 390, String(rw));
  await m.screenshot({ path: "dev/test-recap.png", fullPage: true });
  const single = await m.evaluate(() => {
    const { state, showReveal, currentWeekId } = window.tpRecap; const w = state.weeks[currentWeekId()]; const g = w.games[0]; const out = {};
    const run = (won, fg) => { showReveal(w, {}, [{ g, won, fg, by: 3.5, txt: "UGA -10.5" }]); const e = document.querySelector("#reveal"); return e.className + "|" + e.querySelector("h2").textContent; };
    out.win = run(true, false); out.loss = run(false, false); out.fg = run(true, true); document.querySelector("#reveal").remove(); return out;
  });
  check("single game reveal wording", single.win === "win|You covered!" && single.loss === "loss|Bummer, you didn\u2019t cover." && single.fg === "win fggood|It\u2019s good! +3", JSON.stringify(single));
  await m.evaluate(() => localStorage.removeItem(window.tpRecap.seenKey()));
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  check("first visit after a week closes opens the sealed sheet", (await m.locator("#reveal.sealed").count()) === 1);
  await m.click("#reveal [data-rvclose]");
  // A full league: 14 pickers over two weeks, drawn on the page with made-up picks.
  const full = await m.evaluate(() => {
    const { state, recapFacts, renderRecap, currentWeekId } = window.tpRecap;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const base = state.weeks[currentWeekId()]; const wid2 = base.id + "b";
    state.weeks[wid2] = { ...base, id: wid2, week: base.week + 1 };
    const ids = Array.from({ length: 14 }, (_, i) => "p" + i);
    const nameList = ["Connor West", "Ryan Mills", "Zach Wells", "Tim Reed", "Sam Ford", "Luke Hale", "Drew Pope", "Matt Cole", "Ben Hart", "Cody Lane", "Jake Moss", "Nate Webb", "Evan Ross", "Pete Dunn"];
    ids.forEach((id, i) => (state.names[id] = nameList[i]));
    for (const wid of [base.id, wid2]) {
      const players = {}; const end = Date.parse(base.deadline);
      ids.forEach((id, i) => { const sel = {}; for (const g of base.games) sel[g.id] = rnd() < 0.55 ? "home" : "away";
        players[id] = { sel, lock: base.games[i % 5].id, tb: 30 + Math.floor(rnd() * 60), history: [{ at: new Date(end - (i + 1) * 3 * 3600e3).toISOString(), note: "saved" }] }; });
      state.reveals[wid] = { players, excluded: [], lockedAt: base.deadline };
    }
    const scoreBig = { g1: [3, 58], g2: [31, 28], g3: [17, 21], g4: [28, 24], g5: [10, 45] };
    state.weeks[wid2].results = Object.fromEntries(Object.entries(scoreBig).map(([k, [a, h]]) => [k, { away: a, home: h, final: true, void: false }]));
    const facts = recapFacts(wid2); const text = JSON.stringify(facts);
    const bad = facts.filter((f) => f.tone === "bad" && ["Intentional grounding", "Loss of downs"].includes(f.tag)).map((f) => f.title.split(" ")[0]);
    state.recapWeek = wid2; location.hash = "#recap"; renderRecap();
    return { n: facts.length, tags: facts.map((f) => f.tag), text, bad, width: document.documentElement.scrollWidth };
  });
  check("recap works for a full league", full.n >= 10 && !/undefined|NaN/.test(full.text), JSON.stringify(full.tags));
  check("a negative award never repeats a picker", new Set(full.bad).size === full.bad.length, full.bad.join());
  check("full recap has no sideways scroll", full.width <= 390, String(full.width));
  await m.waitForTimeout(100); await m.screenshot({ path: "dev/test-recap-full.png", fullPage: true });
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(200);
  check("recap banner clears once read", (await m.locator(".recapban, .cdrecap").count()) === 0);
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#standings")); await m.waitForTimeout(300);
  const st = await m.textContent("#v-standings");
  check("standings show the week", st.includes("Week 10") && st.includes("Mike T."));
  check("The Computer plays", st.includes("The Computer"));
  { const f = await m.evaluate(() => { const o = {}; document.querySelectorAll("#v-standings details.fold").forEach(d => o[d.dataset.fold] = d.open); return o; });
    check("Standings sections fold: season open, the rest closed", f.season === true && f.week === false && Object.entries(f).every(([k, v]) => k === "season" || !v), JSON.stringify(f));
    await m.click('#v-standings details.fold[data-fold="week"] > summary'); await m.evaluate(() => (location.hash = "#rules")); await m.waitForTimeout(200); await m.evaluate(() => (location.hash = "#standings")); await m.waitForTimeout(300);
    check("an opened fold stays open after a redraw", await m.evaluate(() => document.querySelector('#v-standings details.fold[data-fold="week"]').open));
    await m.evaluate(() => (location.hash = "#players")); await m.waitForTimeout(300);
    const pf = await m.evaluate(() => [...document.querySelectorAll("#v-players details.fold")].map(d => d.dataset.fold + ":" + d.open));
    check("Pickers: card open, Rank by week next and closed, the rest closed", pf[0] === "profile:true" && pf[1] === "trend:false" && pf.slice(1).every(x => x.endsWith(":false")), pf.join(","));
    check("Profile tab reads Settings", (await m.textContent('nav.tabs a[data-v="profile"]')).trim() === "Settings");
    await m.evaluate(() => (location.hash = "#standings")); await m.waitForTimeout(200); }
  { const hv = m.locator("#v-standings .hvc"); if (await hv.count()) { await hv.scrollIntoViewIfNeeded(); await hv.locator("xpath=..").screenshot({ path: "dev/test-hvc.png" }); } }
  check("Standings show Humans vs the Computer as win rates", /Humans vs the Computer: league \d+-\d+ \(\d+\.\d%\), the Computer \d+-\d+ \(\d+\.\d%\)/.test(st), (st.match(/Humans vs[^.]*\./) || [""])[0]);
  // The belt, hot hand, rank arrows, near miss, and the week dropdown (items 51, 56, 53, 52, 40), drawn on the page with three made-up weeks.
  const pz = await m.evaluate(() => {
    const T = window.tpRecap; const { state } = T;
    const keep = { weeks: state.weeks, reveals: state.reveals, config: state.config, roster: state.roster, pickedIn: state.pickedIn, uid: state.uid, names: { ...state.names }, stWeek: state.stWeek };
    const games = Array.from({ length: 10 }, (_, i) => ({ id: "q" + i, slot: i + 1, away: "Away" + i, home: "Home" + i, homeLine: -0.5 }));
    const res = Object.fromEntries(games.map((g) => [g.id, { home: 20, away: 10, final: true, void: false }]));
    const sheet = (k, tb) => ({ sel: Object.fromEntries(games.map((g, i) => [g.id, i < k ? "home" : "away"])), lock: null, tb });
    const wk = (n) => ({ id: "2026-x" + n, season: 2026, week: n, status: "final", deadline: "2026-11-0" + n + "T16:15:00Z", games, results: res });
    const plan = { 1: [8, 5, 7], 2: [7, 9, 6], 3: [7, 2, 7] };
    state.weeks = {}; state.reveals = {};
    for (const n of [1, 2, 3]) { const w = wk(n); state.weeks[w.id] = w; const [a, b, c] = plan[n]; state.reveals[w.id] = { players: { hA: sheet(a, 30), hB: sheet(b, 30), hC: sheet(c, 40) }, excluded: [] }; }
    state.config = { ...keep.config, season: 2026, removed: [] }; state.roster = ["hA", "hB", "hC"]; state.pickedIn = ["hA", "hB", "hC"];
    Object.assign(state.names, { hA: "Al Able", hB: "Bo Baker", hC: "Cy Cole" });
    const out = { belt: T.beltOf(), hotA: T.hotOf("hA"), hotB: T.hotOf("hB"), hotC: T.hotOf("hC"), moves: T.rankMoves(["hA", "hB", "hC"]) };
    state.uid = "hC"; out.nearC3 = T.nearMiss("2026-x3"); out.nearC2 = T.nearMiss("2026-x2"); state.uid = "hA"; out.nearA3 = T.nearMiss("2026-x3");
    state.stWeek = undefined; location.hash = "#standings"; T.renderStandings();
    const v = document.querySelector("#v-standings"); out.opts = [...v.querySelectorAll("#stWeekSel option")].map((o) => o.textContent);
    const row = (n) => [...v.querySelectorAll("table.szt tbody tr")].filter((tr) => tr.textContent.includes(n)).pop();
    out.rowA = row("Al Able").innerHTML; out.rowC = row("Cy Cole").textContent; out.rowB = row("Bo Baker").textContent;
    out.width = document.documentElement.scrollWidth;
    const sel = v.querySelector("#stWeekSel"); sel.value = "2026-x1"; sel.dispatchEvent(new Event("change", { bubbles: true }));
    out.picked = document.querySelector('#v-standings [data-fold="week"] h2').textContent;
    window.__payRestore = () => { Object.assign(state, keep); T.render(); };
    return out;
  });
  check("the belt goes to the latest week's winner, on the tiebreaker", pz.belt && pz.belt.pids.join() === "hA" && pz.belt.week === 3, JSON.stringify(pz.belt));
  check("hot hand: 7 or more is hot, two or more straight is a heater, a cold week ends it", pz.hotA && pz.hotA.n === 3 && !pz.hotB && pz.hotC && pz.hotC.n === 1, JSON.stringify([pz.hotA, pz.hotB, pz.hotC]));
  check("rank arrows count places moved since the latest week began", pz.moves.hA === 0 && pz.moves.hC === 1 && pz.moves.hB === -1, JSON.stringify(pz.moves));
  check("near miss: a tiebreaker loss and one short of a hot week", /Tied for the top score in Week 3/.test(pz.nearC3.join()) && /hot week/.test(pz.nearC2.join()) && pz.nearA3.length === 0, JSON.stringify([pz.nearC3, pz.nearC2, pz.nearA3]));
  check("season table shows the belt, the heater, and the arrows", /beltic/.test(pz.rowA) && /\u00d73/.test(pz.rowA) && /\u25B21/.test(pz.rowC) && /\u25BC1/.test(pz.rowB), JSON.stringify([pz.rowC, pz.rowB]));
  check("week dropdown lists the season's weeks and shows the one picked", pz.opts.join() === "Week 3,Week 2,Week 1" && pz.picked === "Week 1", JSON.stringify([pz.opts, pz.picked]));
  check("standings with the new marks have no sideways scroll", pz.width <= 390, String(pz.width));
  await m.evaluate(() => { window.tpRecap.renderStandings(); }); await m.waitForTimeout(100);
  await m.screenshot({ path: "dev/test-payoffs.png", fullPage: true });
  await m.evaluate(() => window.__payRestore());
  // Season table: who shows, correct pick %, and the sort.
  const season = await m.evaluate(async () => {
    const { state } = window.tpRecap; const { seasonRows, pickPct, pctText, seasonSort } = window.tpStats;
    const server = await (await fetch("/api/state")).json();
    const keep = { roster: state.roster, pickedIn: state.pickedIn, sort: state.seasonSort };
    state.roster = [...state.roster, "open0", "tbOnly"]; state.pickedIn = [...state.pickedIn, "open0"];
    const ids = seasonRows(false, true).map((r) => r.pid);
    const zero = seasonRows(false, true).find((r) => r.pid === "open0");
    Object.assign(state, { roster: keep.roster, pickedIn: keep.pickedIn });
    const a = { pid: "a", w: 6, l: 4 }, b = { pid: "b", w: 3, l: 1 }, c = { pid: "c", w: 0, l: 0 }, d = { pid: "d", w: 3, l: 2 }, e = { pid: "e", w: 6, l: 4 }, f = { pid: "f", w: 12, l: 8 };
    state.seasonSort = "pct"; const order = seasonSort([c, a, e, f, b, d]).map((r) => r.pid).join(""); state.seasonSort = "pts"; const plain = seasonSort([c, a]).map((r) => r.pid).join(""); state.seasonSort = keep.sort;
    return { me: server.pickedIn.includes(state.uid), noSides: server.pickedIn.every((x) => typeof x === "string"), zero: ids.includes("open0"), rec: zero && [zero.w, zero.l, zero.pts], tbOnly: ids.includes("tbOnly"), bot: ids.includes("__bot") || ids.some((x) => /bot|robo/i.test(x)), order, plain, pct: pctText({ w: 5, l: 3 }), none: pctText({ w: 0, l: 0 }), nullPct: pickPct({ w: 0, l: 0 }) };
  });
  check("a picker with one game in shows at 0-0; an empty sheet does not", season.me && season.noSides && season.zero && season.rec.join() === "0,0,0" && !season.tbOnly, JSON.stringify(season));
  // Class badges: server sends each picker's first season; Redshirt for 2026; none for the Computer; removed pickers left off the Classes panel.
  const cls = await m.evaluate(async () => {
    const { state } = window.tpRecap; const { classYear, classBadge, classPanel } = window.tpStats;
    const server = await (await fetch("/api/state")).json();
    const keep = { classOf: state.classOf, pickedIn: state.pickedIn, config: state.config };
    state.classOf = { ...state.classOf, r26: 2026, n27: 2027, gone: 2026 }; state.pickedIn = [...state.pickedIn, "r26", "n27", "gone"];
    state.config = { ...state.config, removed: [...((state.config && state.config.removed) || []), "gone"] };
    const out = { mine: server.classOf && server.classOf[server.me.id], rs: classBadge("r26"), std: classBadge("n27"), bot: classBadge("__bot") + (classYear("__bot") || ""), none: classBadge("nobody"), panel: classPanel("r26") };
    Object.assign(state, keep); return out;
  });
  check("class badges: Redshirt 2026, Class of 2027, none for the Computer", cls.mine === 2026 && /Redshirt Class of 2026/.test(cls.rs) && /clsb rs/.test(cls.rs) && /Class of 2027/.test(cls.std) && !/ rs/.test(cls.std) && cls.bot === "" && cls.none === "", JSON.stringify({ mine: cls.mine, bot: cls.bot }));
  check("Classes panel lists each class and hides removed pickers", /Classes/.test(cls.panel) && /data-pk="r26"/.test(cls.panel) && /data-pk="n27"/.test(cls.panel) && !/data-pk="gone"/.test(cls.panel) && cls.panel.indexOf("Redshirt") < cls.panel.indexOf("Class of 2027"));
  check("correct pick % rounds to a whole number, a dash before any graded pick", season.pct === "63%" && season.none === "–" && season.nullPct === null, JSON.stringify(season));
  check("Pct sort: best first, more correct picks on a tie, no graded picks last", season.order === "bfaedc" && season.plain === "ca", JSON.stringify(season));
  const rankBefore = await m.locator("#v-standings .board:has(h2:text-matches('Season')) tbody tr td:first-child").allTextContents();
  await m.click("[data-seasonsort=pct]");
  check("tapping Pct says the sort is on and # stays the real rank", (await m.textContent("#v-standings")).includes("Sorted by correct pick %") && (await m.getAttribute("[data-seasonsort=pct]", "aria-pressed")) === "true" && [...(await m.locator("#v-standings .board:has(h2:text-matches('Season')) tbody tr td:first-child").allTextContents())].sort().join() === [...rankBefore].sort().join());
  await m.click("[data-seasonsort=pts]");
  check("tapping Pts goes back to points", !(await m.textContent("#v-standings")).includes("Sorted by correct pick %"));
  // A full season's numbers and long names must fit a phone with no sideways scroll.
  const vp = m.viewportSize();
  for (const width of [360, 390]) {
    await m.setViewportSize({ width, height: 740 });
    const fit = await m.evaluate(() => { const box = [...document.querySelectorAll("#v-standings .board")].find((b) => /Season/.test(b.querySelector("h2").textContent)).querySelector(".tablewrap");
      box.querySelectorAll("tbody tr").forEach((tr) => { const c = tr.children; c[1].lastChild.textContent = "Christopher Montgomery"; c[2].innerHTML = '<span class="marks">\u{1F9BE}\u{1F525}\u00d73<span class="beltic"><svg class="belt" viewBox="0 0 34 18"></svg></span></span>'; ["112", "78-52", "60%", "14-6", "123"].forEach((t, i) => (c[i + 3].textContent = t)); });
      return { sw: box.scrollWidth, cw: box.clientWidth, cells: [...box.querySelector("tbody tr").children].map((x) => Math.round(x.getBoundingClientRect().width)), head: [...box.querySelectorAll("thead th")].map((x) => Math.round(x.getBoundingClientRect().width)) }; });
    check(`season table fits a ${width} wide phone`, fit.sw <= fit.cw, JSON.stringify(fit));
  }
  await m.setViewportSize(vp);
  // Survivor end and resurrection, drawn on the page with made-up weeks.
  const sv = await m.evaluate(() => {
    const { state, survivorBoard, survivorGrid, survivorRevived, survivorOpen, renderSurvivor } = window.tpRecap;
    const saved = { weeks: state.weeks, reveals: state.reveals, config: state.config, roster: state.roster };
    const mk = (id, week, day, res) => ({ id, week, status: "final", deadline: `2026-${day}T16:15:00Z`, games: [{ id: "a", home: "H1", away: "A1", homeLine: -1.5, slot: 1 }, { id: "b", home: "H2", away: "A2", homeLine: -1.5, slot: 2 }], results: { a: { home: res ? 10 : 0, away: res ? 0 : 10, final: true }, b: { home: res ? 10 : 0, away: res ? 0 : 10, final: true } } });
    state.config = { ...saved.config, survivorStart: "2026-w11", survivorEnd: "2026-11-29T06:00:00Z" }; state.roster = ["x", "y", "z"];
    const pick = (t) => ({ sel: {}, surv: t });
    const load = (weeks, reveals) => { state.weeks = weeks; state.reveals = reveals; };
    const home = (g) => ({ g, s: "home" }), away = (g) => ({ g, s: "away" });
    const out = {};
    // Week 11: z goes out. Week 12: x and y both go out, so they are resurrected. Week 13 is the last week.
    const w = { "2026-w11": mk("2026-w11", 11, "11-14", true), "2026-w12": mk("2026-w12", 12, "11-21", true), "2026-w13": mk("2026-w13", 13, "11-28", true), "2026-w14": { ...mk("2026-w14", 14, "12-05", true), status: "open" } };
    const r = (a, b, c) => ({ players: { x: pick(a), y: pick(b), z: pick(c) } });
    load({ "2026-w11": w["2026-w11"], "2026-w12": w["2026-w12"] }, { "2026-w11": r(home("a"), home("b"), away("a")), "2026-w12": r(away("a"), away("b"), null) });
    const a1 = survivorBoard().filter((x) => x.pid !== "bot"); out.rev = Object.keys(survivorRevived()); out.alive = a1.filter((x) => x.alive).map((x) => x.pid).join();
    out.grid = survivorGrid().rows.filter((x) => x.alive && x.pid !== "bot").map((x) => x.pid).sort().join();
    // Both lose in the last week: they share, nobody is revived.
    load({ "2026-w11": w["2026-w11"], "2026-w12": w["2026-w12"], "2026-w13": w["2026-w13"] }, { "2026-w11": r(home("a"), home("b"), away("a")), "2026-w12": r(away("a"), away("b"), null), "2026-w13": r(away("a"), away("b"), null) });
    out.lastRev = Object.keys(survivorRevived()); out.lastAlive = survivorBoard().filter((x) => x.pid !== "bot" && x.alive).length;
    // A late joiner misses the first week: out, and everyone's resurrection does not bring them back.
    state.roster = ["x", "y", "late"];
    load({ "2026-w11": w["2026-w11"] }, { "2026-w11": { players: { x: pick(away("a")), y: pick(away("b")) } } });
    const lb = survivorBoard().filter((x) => x.pid !== "bot");
    out.lateRev = Object.keys(survivorRevived()).join(); out.lateAlive = lb.filter((x) => x.alive).map((x) => x.pid).sort().join(); out.lateOut = lb.find((x) => x.pid === "late").out?.week;
    out.lateGrid = survivorGrid().rows.find((x) => x.pid === "late").alive;
    state.roster = ["x", "y", "z"];
    // Two pickers still alive after the last week share the title. Week 14 has no Survivor.
    load({ "2026-w13": w["2026-w13"], "2026-w14": w["2026-w14"] }, { "2026-w13": r(home("a"), home("b"), away("a")) });
    state.config.survivorStart = "2026-w13"; location.hash = "#survivor"; renderSurvivor();
    out.share = document.querySelector("#v-survivor .svwin")?.textContent || ""; out.open14 = survivorOpen("2026-w14"); out.open13 = survivorOpen("2026-w13");
    // One picker left who loses is not revived.
    load({ "2026-w11": w["2026-w11"], "2026-w12": w["2026-w12"] }, { "2026-w11": r(home("a"), away("b"), away("a")), "2026-w12": r(away("a"), null, null) });
    state.config.survivorStart = "2026-w11"; out.lone = Object.keys(survivorRevived()).length;
    Object.assign(state, saved); return out;
  });
  check("everyone out in one week are resurrected", sv.rev.join() === "2026-w12" && sv.alive === "x,y" && sv.grid === "x,y", JSON.stringify(sv));
  check("no resurrection in Survivor's last week", sv.lastRev.join() === "2026-w12" && sv.lastAlive === 0, JSON.stringify(sv));
  check("pickers alive after the last week share the title", sv.share.includes("share Survivor"), sv.share);
  check("no Survivor after the Nov 28 week", sv.open14 === false && sv.open13 === true, JSON.stringify(sv));
  check("a lone picker is not resurrected", sv.lone === 0, JSON.stringify(sv));
  check("a late joiner is out and stays out through a resurrection", sv.lateRev === "2026-w11" && sv.lateAlive === "x,y" && sv.lateOut === 11 && sv.lateGrid === false, JSON.stringify(sv));
  // ---- Survivor runs and the Run 2 conference lock (item 10, Nov 15) ----
  const r2 = await m.evaluate(() => {
    const S = window.tpSurv, { state } = window.tpRecap;
    const saved = { weeks: state.weeks, reveals: state.reveals, config: state.config, roster: state.roster, rankings: state.rankings, uid: state.uid, draft: state.draft, myPicks: state.myPicks, svRun: state.svRun };
    const out = {};
    try {
      state.rankings = { ...(saved.rankings || {}), ats: { teams: [["Georgia", "SEC"], ["Alabama", "SEC"], ["Ohio State", "Big Ten"], ["Michigan", "Big Ten"], ["Notre Dame", "Independent"], ["Navy", "AAC"]].map(([team, conf]) => ({ team, conf })) } };
      state.config = { ...saved.config, survivorStart: "2026-w12", currentWeek: "2026-w14", survivorRuns: [{ n: 1, from: null, to: "2026-11-15T06:00:00Z", rule: "team" }, { n: 2, from: "2026-11-15T06:00:00Z", to: "2026-12-06T06:00:00Z", rule: "conf" }] };
      state.roster = ["x", "y", "z"];
      const G = [{ id: "a", away: "Georgia", home: "Alabama", homeLine: 1.5, modelLine: 6.5, slot: 1 }, { id: "b", away: "Michigan", home: "Ohio State", homeLine: -1.5, modelLine: -4.5, slot: 2 }, { id: "c", away: "Navy", home: "Notre Dame", homeLine: -1.5, modelLine: 1.5, slot: 3 }];
      // Every game: away wins by 10, so the away side covers.
      const fin = { a: { away: 20, home: 10, final: true }, b: { away: 20, home: 10, final: true }, c: { away: 20, home: 10, final: true } };
      const wk = (id, week, d, status) => ({ id, week, season: 2026, status, deadline: d, games: G, results: status === "final" ? fin : {} });
      state.weeks = { "2026-w12": wk("2026-w12", 12, "2026-11-14T16:15:00Z", "final"), "2026-w13": wk("2026-w13", 13, "2026-11-21T16:15:00Z", "final"), "2026-w14": wk("2026-w14", 14, "2026-11-28T16:15:00Z", "open") };
      const P = (g, s) => ({ sel: {}, surv: { g, s } });
      // Run 1 (w12): x takes Georgia (covers), y takes Alabama (out), z takes Ohio State (out). x wins Run 1 outright.
      // Run 2 (w13): x takes Georgia again (allowed, new run) and burns the SEC; y is back in and takes Michigan; z has no sheet, so z sits out Run 2.
      state.reveals = { "2026-w12": { players: { x: P("a", "away"), y: P("a", "home"), z: P("b", "home") } }, "2026-w13": { players: { x: P("a", "away"), y: P("b", "away") } } };
      out.runs = ["2026-w12", "2026-w13", "2026-w14"].map((k) => S.survRunOf(k)?.n).join();
      out.now = S.survRunNow().n;
      out.r1 = S.survivorChampions(S.survRuns()[0]).join();
      const b2 = S.survivorBoard(S.survRuns()[1]).filter((r) => r.pid !== "bot");
      out.r2alive = b2.filter((r) => r.alive).map((r) => r.pid).sort().join();
      out.used = S.survivorUsedRun("x", "2026-w14");
      out.indep = S.survConf("Notre Dame");
      const D = { ...S.realStats(), wids: ["2026-w12"], week: (k) => state.weeks[k], players: (k) => state.reveals[k].players };
      const card = document.createElement("div"); card.innerHTML = S.careerPanel(D, "x"); out.career = card.textContent;
      // The Computer in Run 2 never takes a team from a conference it burned.
      const bs = S.botSurv(state.weeks["2026-w14"]); const bw13 = S.botSurv(state.weeks["2026-w13"]);
      const team = (s) => s && (s.s === "home" ? G.find((g) => g.id === s.g).home : G.find((g) => g.id === s.g).away);
      out.bot = [team(bw13), team(bs)].map((t) => t && S.survConf(t)).join("|");
      // The sheet grays out burned teams for x in the Nov 28 week.
      state.uid = "x"; state.draft = { sel: {}, lock: null, tb: null, surv: null }; state.myPicks = { weeks: {} };
      location.hash = "#picks"; S.renderPicks();
      const opts = [...document.querySelectorAll("#survSel option")].filter((o) => o.value);
      out.disabled = opts.filter((o) => o.disabled).map((o) => o.textContent.trim().split(" ")[1]).sort().join();
      out.enabled = opts.filter((o) => !o.disabled).length;
      out.sheetNote = document.querySelector("#survPanel")?.textContent || "";
      // Survivor tab: a Run 1 / Run 2 switch; Run 2 shows the conference lock note; Run 1 names its champion.
      location.hash = "#survivor"; state.svRun = undefined; S.renderSurvivor();
      out.switch = [...document.querySelectorAll("#v-survivor [data-svrun]")].map((b) => b.textContent.trim() + ":" + b.getAttribute("aria-pressed")).join("|");
      out.tab2 = document.querySelector("#v-survivor .svrule")?.textContent || "";
      document.querySelector('#v-survivor [data-svrun="1"]').click();
      out.tab1 = document.querySelector("#v-survivor .svwin")?.textContent || "";
      // GroupMe Picks live card for Run 2's first week announces the twist.
      out.first13 = S.gmRunFirst(state.weeks["2026-w13"]); out.first14 = S.gmRunFirst(state.weeks["2026-w14"]);
      out.last12 = S.gmRunLast(state.weeks["2026-w12"]); out.last13 = S.gmRunLast(state.weeks["2026-w13"]);
    } catch (e) { out.err = String(e && e.stack || e); }
    Object.assign(state, saved); location.hash = "#picks";
    return out;
  });
  check("Survivor weeks map to their runs: Nov 14 is Run 1, Nov 21 and Nov 28 are Run 2", r2.runs === "1,2,2" && r2.now === 2, JSON.stringify(r2));
  check("Run 1's lone survivor is its champion", r2.r1 === "x", JSON.stringify(r2));
  check("Run 2 starts everyone alive again, and a picker who misses its first week sits it out", r2.r2alive === "x,y", JSON.stringify(r2));
  check("a team used in Run 1 can be picked again in Run 2", r2.used && r2.used.teams.length === 1 && r2.used.confs[0] === "SEC", JSON.stringify(r2));
  check("Notre Dame counts as the Independents", r2.indep === "Independents");
  check("each Survivor run won is a career win", /Survivor wins\s*1/.test(r2.career), r2.career);
  check("The Computer never reuses a burned conference in Run 2", r2.bot && r2.bot.split("|").length === 2 && r2.bot.split("|")[0] !== r2.bot.split("|")[1], JSON.stringify(r2));
  check("the sheet grays out every team from a burned conference", r2.disabled === "Alabama,Georgia" && r2.enabled === 4, JSON.stringify({ d: r2.disabled, e: r2.enabled }));
  check("the sheet explains the conference lock in plain words", /conference lock/i.test(r2.sheetNote) && /whole conference/.test(r2.sheetNote) && /Burned:\s*SEC/.test(r2.sheetNote), r2.sheetNote);
  check("the Survivor tab has a Run 1 and Run 2 switch, on Run 2 by default", /Run 1.*:false\|Run 2.*:true/.test(r2.switch), r2.switch);
  check("Run 2's board explains the conference lock", /whole conference is used up/.test(r2.tab2), r2.tab2);
  check("Run 1's board names its champion outright", /wins Survivor Run 1 outright/.test(r2.tab1), r2.tab1);
  check("the run's first and last weeks are known for the GroupMe cards", r2.first13 === true && r2.first14 === false && r2.last12 === true && r2.last13 === false, JSON.stringify(r2));
  check("the Run 2 test ran without errors", !r2.err, r2.err);
  // ---- A run won early (Benton, Nov 29): one picker left alive before the run's last week wins it then ----
  const ee = await m.evaluate(() => {
    const S = window.tpSurv, { state } = window.tpRecap;
    const saved = { weeks: state.weeks, reveals: state.reveals, config: state.config, roster: state.roster, rankings: state.rankings, uid: state.uid, draft: state.draft, myPicks: state.myPicks, svRun: state.svRun, view: state.view };
    const out = {};
    try {
      state.rankings = { ...(saved.rankings || {}), ats: { teams: [["Georgia", "SEC"], ["Alabama", "SEC"], ["Ohio State", "Big Ten"], ["Michigan", "Big Ten"], ["Notre Dame", "Independent"], ["Navy", "AAC"]].map(([team, conf]) => ({ team, conf })) } };
      const runs = [{ n: 1, from: null, to: "2026-11-15T06:00:00Z", rule: "team" }, { n: 2, from: "2026-11-15T06:00:00Z", to: "2026-12-06T06:00:00Z", rule: "conf" }];
      state.roster = ["x", "y", "z"];
      const G = [{ id: "a", away: "Georgia", home: "Alabama", homeLine: 1.5, modelLine: 6.5, slot: 1 }, { id: "b", away: "Michigan", home: "Ohio State", homeLine: -1.5, modelLine: -4.5, slot: 2 }, { id: "c", away: "Navy", home: "Notre Dame", homeLine: -1.5, modelLine: 1.5, slot: 3 }];
      const fin = { a: { away: 20, home: 10, final: true }, b: { away: 20, home: 10, final: true }, c: { away: 20, home: 10, final: true } };
      const wk = (id, week, d, status) => ({ id, week, season: 2026, status, deadline: d, games: G, results: status === "final" ? fin : {} });
      const P = (g, s) => ({ sel: {}, surv: { g, s } });
      const set = (w14, w15, rv) => {
        state.config = { ...saved.config, season: 2026, survivorStart: "2026-w13", currentWeek: w15 ? "2026-w15" : "2026-w14", survivorRuns: runs };
        state.weeks = { "2026-w13": wk("2026-w13", 13, "2026-11-21T16:15:00Z", "final"), "2026-w14": wk("2026-w14", 14, "2026-11-28T16:15:00Z", w14) };
        if (w15) state.weeks["2026-w15"] = wk("2026-w15", 15, "2026-12-05T00:00:00Z", w15);
        state.reveals = rv;
      };
      // Run 2, Week 13: x covers with Georgia; y and z lose. x is the last one standing with two weeks left.
      set("open", null, { "2026-w13": { players: { x: P("a", "away"), y: P("a", "home"), z: P("b", "home") } } });
      const e = S.survEnd(S.survRuns()[1]);
      out.end = e && e.wid + ":" + e.pid + ":" + e.week;
      out.champ = S.survivorChampions(S.survRuns()[1]).join();
      out.run14 = S.survRunOf("2026-w14"); out.raw14 = (S.survRunRaw("2026-w14") || {}).n; out.open14 = S.survivorOpen("2026-w14"); out.now = S.survRunNow().n;
      out.bot14 = S.botSurv(state.weeks["2026-w14"]);
      out.last13 = S.gmRunLast(state.weeks["2026-w13"]);
      out.alive14 = S.gmAlive("2026-w14");
      out.skull = (S.survWonMap().x || []).join();
      state.uid = "x"; state.draft = { sel: {}, lock: null, tb: null, surv: null }; state.myPicks = { weeks: {} };
      out.need14 = S.survNeeded("2026-w14");
      location.hash = "#picks"; S.renderPicks(); out.survBox = !!document.querySelector("#survPanel, #survSel, #survBench");
      location.hash = "#survivor"; state.svRun = undefined; S.renderSurvivor(); out.tab = document.querySelector("#v-survivor .svhead")?.textContent || "";
      out.cols = document.querySelectorAll("#v-survivor .svtab thead th").length;
      location.hash = "#standings"; S.renderStandings(); out.stand = document.querySelector("#v-standings .svmini")?.textContent || "";
      out.recap = JSON.stringify(S.recapFacts("2026-w13"));
      // Two left after Week 13; y loses in Week 14 with Conference Champion Week still to come: x wins in Week 14.
      set("final", "open", { "2026-w13": { players: { x: P("a", "away"), y: P("b", "away"), z: P("b", "home") } }, "2026-w14": { players: { x: P("b", "away"), y: P("a", "home") } } });
      const e2 = S.survEnd(S.survRuns()[1]); out.end2 = e2 && e2.wid + ":" + e2.pid; out.run15 = S.survRunOf("2026-w15");
      // Both go out together in Week 14: resurrected, no early winner.
      set("final", "open", { "2026-w13": { players: { x: P("a", "away"), y: P("b", "away"), z: P("b", "home") } }, "2026-w14": { players: { x: P("a", "home"), y: P("b", "home") } } });
      out.end3 = S.survEnd(S.survRuns()[1]); out.run15b = (S.survRunOf("2026-w15") || {}).n;
      // One left only in the run's last week: the normal end, not an early one.
      set("final", "final", { "2026-w13": { players: { x: P("a", "away"), y: P("b", "away") } }, "2026-w14": { players: { x: P("b", "away"), y: P("c", "away") } }, "2026-w15": { players: { x: P("c", "away"), y: P("a", "home") } } });
      out.end4 = S.survEnd(S.survRuns()[1]); out.champ4 = S.survivorChampions(S.survRuns()[1]).join();
      // A week not yet final never ends a run.
      set("locked", null, { "2026-w13": { players: { x: P("a", "away"), y: P("b", "away"), z: P("b", "home") } }, "2026-w14": { players: { x: P("b", "away"), y: P("a", "home") } } });
      out.end5 = S.survEnd(S.survRuns()[1]);
    } catch (err) { out.err = String(err && err.stack || err); }
    Object.assign(state, saved); location.hash = "#picks";
    return out;
  });
  check("one picker left alive before the run's last week wins the run that week", ee.end === "2026-w13:x:13" && ee.champ === "x" && ee.skull === "2", JSON.stringify(ee));
  check("the rest of a run won early has no Survivor pick, for pickers or the Computer", ee.run14 === null && ee.raw14 === 2 && ee.open14 === false && ee.need14 === false && !ee.bot14 && ee.alive14 === null && ee.survBox === false && ee.now === 2, JSON.stringify(ee));
  check("the Survivor tab crowns the early winner and says no pick until the next run", /wins Survivor Run 2 outright/.test(ee.tab) && /Last one standing after Week 13/.test(ee.tab) && /Survivor is done for 2026/.test(ee.tab), ee.tab);
  check("the Survivor tab adds no column for the week after an early end", ee.cols === 3, String(ee.cols));
  check("the Standings Survivor box names the early winner", /won the run in Week 13/.test(ee.stand), ee.stand);
  check("the recap and the Final card call the early winner champion", /Survivor champion/.test(ee.recap) && ee.last13 === true, ee.recap.slice(0, 300));
  check("an early win in a run's middle week ends it there", ee.end2 === "2026-w14:x" && ee.run15 === null, JSON.stringify(ee));
  check("everyone out together still comes back, with no early winner", ee.end3 === null && ee.run15b === 2, JSON.stringify(ee));
  check("one left only after the run's last week is a normal end", ee.end4 === null && ee.champ4 === "x", JSON.stringify(ee));
  check("a week that is not final never ends a run early", ee.end5 === null, JSON.stringify(ee));
  check("the early end test ran without errors", !ee.err, ee.err);
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  // Preview panel, drawn on the page with a made-up preview.
  await m.evaluate(() => { const { state, render } = window.tpRecap; state.preview = { week: 11, set: false, autoOpen: true, linesAt: new Date().toISOString(), games: Object.values(state.weeks)[0].games.slice(0, 5).map((g, i) => ({ ...g, slot: i + 1, awayRank: 3, homeRank: 99 })) }; location.hash = "#picks"; render(); });
  await m.waitForTimeout(200);
  const pvt = await m.textContent("#pvbox");
  check("the preview says picks are not open and lists the games", pvt.includes("You cannot pick yet") && pvt.includes("Tuesday or Wednesday") && (await m.locator("#pvbox .pvg").count()) === 5, pvt.slice(0, 200));
  check("the preview has no pick buttons", (await m.locator("#pvbox button:not(.mulink)").count()) === 0);
  check("each preview game links to its matchup", (await m.locator("#pvbox .mulink").count()) === (await m.locator("#pvbox .pvg").count()));
  await m.evaluate(() => { const { state, render } = window.tpRecap; state.preview.set = true; render(); });
  check("a set slate says the games are set", (await m.textContent("#pvbox")).includes("The 10 games are set"));
  await m.setViewportSize({ width: 390, height: 800 }); await m.waitForTimeout(100);
  check("the preview has no sideways scroll on a phone", (await m.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await m.locator("#pvbox").screenshot({ path: "dev/test-preview.png" });
  await m.evaluate(() => { const { state, render } = window.tpRecap; state.preview = null; render(); });

  // Picker stats on real data
  await m.evaluate(() => (location.hash = "#players")); await m.waitForTimeout(300);
  const ps = await m.textContent("#v-players");
  { const mh = await m.evaluate(() => [window.tpHide.monAfter("2026-12-13T00:00:00Z"), window.tpHide.monAfter("2026-12-12T20:00:00Z"), window.tpHide.monAfter("2026-12-14T03:00:00Z"), window.tpHide.monAfter("2027-01-26T01:30:00Z")].map((x) => new Date(x).toISOString()));
    check("a finished contest tab hides at 12 AM CT the Monday after its last game", mh.join() === "2026-12-14T06:00:00.000Z,2026-12-14T06:00:00.000Z,2026-12-14T06:00:00.000Z,2027-02-01T06:00:00.000Z", mh.join()); }
  check("Pickers shows this season's wins, tendencies, and past picks", /20\d\d wins/.test(ps) && ps.includes("Your tendencies") && ps.includes("Past picks"));
  { await m.click('[data-pks="all"]'); await m.waitForTimeout(150);
    const pa = await m.evaluate(() => ({ t: document.querySelector("#v-players").textContent, on: document.querySelector('[data-pks="all"]').getAttribute("aria-pressed"), w: document.documentElement.scrollWidth, iron: /Iron Man: every pick in for/.test(document.querySelector("#v-players").textContent) }));
    check("the Pickers season filter switches the page to All Time", pa.on === "true" && pa.t.includes("Career wins") && !pa.iron && pa.w <= 390, JSON.stringify({ on: pa.on, w: pa.w, iron: pa.iron }));
    const g = await m.evaluate(() => { const s = document.querySelector("#v-players svg.trend"); if (!s) return "none"; const st = [...s.querySelectorAll("linearGradient stop")].map((x) => x.getAttribute("stop-color")); return st.join(); });
    check("Rank by week draws the picker's line green to red", g === "none" || g === "#1f9d55,#e0a526,#d64032", g);
    await m.evaluate(() => { window.tpRecap.state.pkSeason = undefined; }); }
  check("past picks show the week, record, and rank", /Week 10.*\d pts/.test(ps) && ps.includes("Covered by") && ps.includes("Missed by"), ps.slice(0, 300));
  check("past picks list every game", (await m.locator("#v-players .wkh[open] .pp").count()) === 5);
  // Drop worst week (item 42): a tiny controlled league.
  const dw = await c.evaluate(() => {
    const { tallySeason } = window.tpStats;
    const mk = (k, n, cc) => ({ id: k, season: 2099, week: n, status: "final", confChamp: !!cc, games: [0, 1, 2].map((i) => ({ id: k + i, slot: i + 1, away: "A" + i, home: "H" + i, homeLine: -0.5 })), results: Object.fromEntries([0, 1, 2].map((i) => [k + i, { home: 10, away: 0, final: true, void: false }])) });
    const sh = (k, n, fg, tb) => ({ sel: Object.fromEntries([0, 1, 2].map((i) => [k + i, i < n ? "home" : "away"])), lock: fg ? k + "0" : null, tb });
    const W = ["w1", "w2", "w3", "w4", "w5", "w6"]; const weeks = Object.fromEntries(W.map((k, i) => [k, mk(k, i + 1, k === "w6")]));
    const P = { w1: { a: sh("w1", 3, 1, 10), b: sh("w1", 3, 0, 10), c: sh("w1", 1, 1, 10), d: sh("w1", 2, 0, 10) }, w2: { a: sh("w2", 2, 0, 10), c: sh("w2", 3, 0, 10), d: sh("w2", 2, 0, 30) },
      w3: { a: sh("w3", 1, 0, 10), b: sh("w3", 3, 0, 10), c: sh("w3", 3, 1, 10), d: sh("w3", 3, 1, 10) }, w4: { a: sh("w4", 3, 0, 10), b: sh("w4", 3, 0, 10), c: sh("w4", 3, 1, 10), d: sh("w4", 3, 1, 10) },
      w5: { a: sh("w5", 3, 0, 10), b: sh("w5", 3, 0, 10), c: sh("w5", 3, 1, 10), d: sh("w5", 3, 1, 10) }, w6: { a: sh("w6", 0, 0, 10), b: sh("w6", 3, 0, 10), c: sh("w6", 3, 1, 10), d: sh("w6", 3, 1, 10) } };
    const run = (ks) => tallySeason(ks, (k) => weeks[k], (k) => P[k], ["a", "b", "c", "d"]);
    const four = run(W.slice(0, 4)), all = run(W); const r = (T, id) => T.rows.find((x) => x.pid === id);
    const A4 = r(four, "a"), A = r(all, "a"), B = r(all, "b"), C = r(all, "c"), D = r(all, "d");
    return { fourOfficial: four.official, fourCan: four.can, fourSame: A4.cpts === A4.pts, fourDrop: A4.drop, official: all.official, locked: all.locked,
      aDrop: A.drop, aCount: A.cpts === A.pts - 1, aWL: A.w + A.l, bDrop: B.drop, bMissTb: B.wk.w2.tb, bPlayed: B.weeks, cDrop: C.drop, dDrop: D.drop };
  });
  check("drop worst week is a projection before 5 regular weeks are final", !dw.fourOfficial && dw.fourCan && dw.fourSame && dw.fourDrop === "w3", JSON.stringify(dw));
  check("drop worst week counts once 5 regular weeks are final, never Conference Champion Week", dw.official && dw.locked && dw.aDrop === "w3" && dw.aCount, JSON.stringify(dw));
  check("drop worst week keeps every game in W-L", dw.aWL === 18, JSON.stringify(dw));
  check("a missed week scores 0 with a tiebreaker guess of 0, and it drops", dw.bDrop === "w2" && dw.bMissTb === 10 && dw.bPlayed === 5, JSON.stringify(dw));
  check("a tie for lowest drops fewer field goals made, then the larger tiebreaker miss", dw.cDrop === "w2" && dw.dDrop === "w2", JSON.stringify(dw));
  await m.evaluate(() => (location.hash = "#standings")); await m.waitForTimeout(300);
  const dvw = await m.evaluate(() => { const g = document.querySelector("#v-standings .sview"); if (!g) return { none: true, rule: !!document.getElementById("dropRule") };
    const b = g.querySelector('[data-seasonview="drop"]'); const was = b.getAttribute("aria-pressed"); if (was !== "true") b.click();
    const tags = document.querySelectorAll("#v-standings .dropwk").length; return { tags, rule: !!document.getElementById("dropRule"), width: document.documentElement.scrollWidth }; });
  await m.screenshot({ path: "dev/test-drop.png", fullPage: true });
  check("Standings shows the drop worst week view and the Rules explain it", dvw.rule && (dvw.none || (dvw.tags > 0 && dvw.width <= 400)), JSON.stringify(dvw));
  // Fake extra final weeks so the toggle shows, then restore.
  const dv2 = await m.evaluate(() => { const { state, render } = window.tpRecap; const ks = Object.keys(state.weeks).filter((k) => state.weeks[k].status === "final" && state.reveals[k]);
    if (!ks.length) return { skip: true }; const src = ks[0]; const W0 = state.weeks, R0 = state.reveals; state.weeks = { ...W0 }; state.reveals = { ...R0 };
    const ids = [];
    for (let i = 1; i <= 4; i++) { const k = src + "x" + i; ids.push(k); const w = JSON.parse(JSON.stringify(W0[src])); w.id = k; w.week = (w.week || 0) + i; state.weeks[k] = w;
      const rv = JSON.parse(JSON.stringify(R0[src])); const pids = Object.keys(rv.players || {}); if (i === 2 && pids[0]) delete rv.players[pids[0]]; state.reveals[k] = rv; }
    state.seasonView = "drop"; location.hash = "#standings"; render();
    const out = { proj: document.querySelector("#v-standings .sview") ? document.querySelector("#v-standings .sview").textContent : "", tags: document.querySelectorAll("#v-standings .dropwk").length, missed: [...document.querySelectorAll("#v-standings .dropwk")].some((x) => x.textContent.includes("missed")), width: document.documentElement.scrollWidth };
    window.__dropRestore = () => { state.weeks = W0; state.reveals = R0; state.seasonView = undefined; render(); }; return out; });
  await m.waitForTimeout(200); await m.screenshot({ path: "dev/test-drop.png", fullPage: true });
  await m.evaluate(() => { if (window.__dropRestore) window.__dropRestore(); });
  check("the drop view tags each picker's dropped week, a missed week included", dv2.skip || (dv2.tags > 0 && dv2.missed && dv2.width <= 400), JSON.stringify(dv2));
  // A dummy two season league, drawn into the page by the test only.
  const full2 = await c.evaluate(() => {
    const { state } = window.tpRecap; const { careerPanel, insightPanel, closePanel, pastPanel } = window.tpStats;
    const sampleStats = (() => { const SAMPLE_NAMES=["Connor West","Ryan Mills","Zach Wells","Tim Reed","Sam Ford","Luke Hale","Drew Pope","Matt Cole","Ben Hart","Cody Lane"];
function sampleStats(){if(sampleStats.D)return sampleStats.D;let seed=11;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  const T=["Georgia","Alabama","LSU","Ohio State","Texas","Miami","Oregon","Notre Dame","Ole Miss","Tennessee","Utah","BYU","Indiana","Florida","USC","Michigan","Clemson","Oklahoma","Kentucky","Texas Tech"];
  const ids=SAMPLE_NAMES.map((n,i)=>{const id="sample"+i;state.names[id]=n;return id});const weeks={},reveals={},closing={};
  const plan=[[2025,12],[2025,13],[2026,6],[2026,7],[2026,8],[2026,9]];
  plan.forEach(([season,week],wi)=>{const k=season+"-w"+String(week).padStart(2,"0");const pool=[...T].sort(()=>rnd()-.5);const games=[];const results={};
    for(let i=0;i<10;i++){const id=k+"g"+i;const homeLine=-(Math.floor(rnd()*20)+.5)*(rnd()<.7?1:-1);const g={id,slot:i+1,away:pool[i*2],home:pool[i*2+1],homeLine,modelLine:homeLine+(rnd()-.5)*8,kickoff:new Date(2026,9,3+wi).toISOString(),neutral:false};games.push(g);
      const mv=[0,0,.5,-.5,1,-1,1.5,-1.5,3,-3][Math.floor(rnd()*10)];closing[id]=homeLine+mv;const tot=30+Math.floor(rnd()*50);const diff=Math.round(-homeLine+(rnd()-.5)*30);const home=Math.max(0,Math.round((tot+diff)/2));results[id]={away:Math.max(0,tot-home),home,final:true,void:false}}
    weeks[k]={id:k,season,week,status:"final",deadline:new Date(2026,9,3+wi).toISOString(),games,results};
    const players={};ids.forEach((id,i)=>{const sel={};for(const g of games)sel[g.id]=rnd()<.5?"home":"away";const a=games[(i+wi)%10];players[id]={sel,lock:a.id,tb:35+Math.floor(rnd()*50),surv:season===2026?{g:a.id,s:sel[a.id]}:null}});reveals[k]={players}});
  const wids=Object.keys(weeks).sort();
  return sampleStats.D={ids,wids,week:k=>weeks[k],players:k=>reveals[k].players,closing,done:s=>s<2026,survivor:s=>s===2025?[ids[1]]:[ids[2],ids[5]],bowl:s=>s===2025?[ids[3]]:[],cfp:s=>s===2025?[ids[0],ids[4]]:[]}}
 return sampleStats; })();
    const D = sampleStats(); const el = document.querySelector("#v-players");
    const draw = (p) => (el.innerHTML = careerPanel(D, p) + insightPanel(D, p) + closePanel(D) + pastPanel(D, p));
    const stat = () => el.querySelector(".stats").textContent;
    draw("sample0"); const text = el.textContent; const co = stat();
    const row = [...el.querySelectorAll("table.plain tbody tr")].find((t) => t.textContent.includes("The Computer"));
    const out = { text, co, rob: row ? row.cells[0].textContent : "none", width: document.documentElement.scrollWidth };
    draw("sample3"); out.bowl = stat();
    const k = D.wids[D.wids.length - 1]; const win = window.tpStats.statWinners(D, k)[0]; draw(win); out.before = stat();
    D.week(k).confChamp = true; draw(win); out.after = stat(); return out;
  });
  check("stats panels fill with a full season", full2.text.includes("Hurt them most") && full2.text.includes("Beat the close") && full2.text.includes("Past picks") && !full2.text.includes("No team has burned"), full2.text.slice(0, 300));
  check("stats have no undefined or NaN", !/undefined|NaN|null/.test(full2.text));
  check("The Computer is in Beat the close with no rank", full2.rob === "", full2.rob);
  check("career counts season, Bowl, and CFP wins", /Bowl wins1/.test(full2.bowl), full2.bowl);
  { const num = (t, l) => { const m = t.match(new RegExp(l + "(\\d+)")); return m ? +m[1] : 0; };
    check("Conference Champion Week wins count apart from weekly wins", num(full2.after, "Weekly wins") === num(full2.before, "Weekly wins") - 1 && num(full2.after, "Conf Champ wins") === num(full2.before, "Conf Champ wins") + 1, full2.before + " | " + full2.after); }
  check("a shared win is a Co-Champion credit", /Co-Champion[1-9]/.test(full2.co), full2.co);
  check("stats have no sideways scroll on a phone", full2.width <= 390, String(full2.width));
  check("the sample preview is gone", (await m.locator("[data-sample]").count()) === 0);
  const bc = await m.evaluate(() => {
    const { closeOf } = window.tpStats;
    const g = { id: "a", homeLine: -6.5 }, g2 = { id: "b", homeLine: 3.5 }, g3 = { id: "c", homeLine: -2.5 }; const w = { games: [g, g2, g3], results: {} };
    const D = { wids: ["k"], week: () => w, closing: { a: -9.5, b: 2.5, c: -2.5 }, players: () => ({ p: { sel: { a: "home", b: "away", c: "home" } } }) };
    return closeOf(D, "p");
  });
  check("Beat the close math: moved games only, signed gains", bc.n === 2 && bc.beat === 1 && bc.flat === 1 && bc.avg === 1, JSON.stringify(bc));
  // Payouts on the Rules page
  await m.evaluate(() => { location.hash = "#rules"; document.querySelector("#payouts").open = true; }); await m.waitForTimeout(200);
  const payTxt = async () => [await m.textContent("#payPot"), await m.textContent("#payTotal"), await m.textContent("#payRows")];
  let pay = await payTxt();
  check("Payouts say 2026 is free and hypothetical", (await m.textContent("#payouts .paynote")).includes("free test season"));
  const shares = await m.$$eval("#payRows tr td:nth-child(2)", (e) => e.map((x) => parseFloat(x.textContent)));
  check("payout shares add up to 100% at 13 weeks and 4 runs", shares.reduce((a, b) => a + b, 0) + 12 * 1 + 3 * 3.75 === 100, shares.join());
  check("pot starts at $2,000 and $600 for 1st", pay[0].includes("$2,000") && pay[2].includes("$600"), pay[0]);
  check("Nov 20 plan: season 30/10/5, Conf Champ 5, Award Watch 1, Bowl winner 5, CFP 10/5", /Season standings · 1st30%/.test(pay[2]) && /Conference Champion Week · Winner5%/.test(pay[2]) && /Award Watch · Winner1%/.test(pay[2]) && /Bowl Pick 'em · Winner5%/.test(pay[2]) && !/Bowl Pick 'em · 2nd/.test(pay[2]) && /CFP bracket · 2nd5%/.test(pay[2]), pay[2]);
  await m.fill("#payWeeks", "2"); await m.selectOption("#payBowl", "5");
  pay = await payTxt();
  check("scenario adds up: 2 weekly wins and the Bowl win is $140", pay[1].includes("$140") && pay[1].includes("+$40"), pay[1]);
  await m.fill("#payRuns", "1"); await m.fill("#paySplit", "2");
  pay = await payTxt();
  check("a shared Survivor run splits its prize", pay[1].includes("$178"), pay[1]);
  await m.selectOption("#payAN", "1"); pay = await payTxt();
  check("Army-Navy adds 1% of the pot", pay[1].includes("$198"), pay[1]);
  await m.selectOption("#payAW", "1"); pay = await payTxt();
  check("Award Watch adds 1% of the pot", pay[1].includes("$218"), pay[1]);
  await m.selectOption("#payAW", "0"); await m.selectOption("#payAN", "0");
  check("the calculator stops at 13 weeks and 4 runs", (await m.getAttribute("#payWeeks", "max")) === "13" && (await m.getAttribute("#payRuns", "max")) === "4");
  const contests = await m.$eval("#contests", (e) => e.textContent);
  check("Conference Champion Week moved out of Contests still to come and into the live rules (item 1)", !/<h3[^>]*>Conference Champion Week/.test(await m.$eval("#contests", (e) => e.innerHTML)) && /every FBS conference title game/.test(await m.$eval("#v-rules", (e) => e.textContent)));
  check("the Rules page lists every planned contest", ["Survivor in 2027"].every((x) => contests.includes(x)) && !contests.includes("Bowl") && !contests.includes("CFP bracket") && !contests.includes("Army-Navy") && !contests.includes("Second Survivor run"));
  { const sv = await m.$eval("#v-rules", (e) => e.textContent);
    check("the live Survivor rules explain Run 2's conference lock in plain words", /Run 2 twist, the conference lock/.test(sv) && /whole conference/.test(sv) && /Notre Dame burns the Independents/.test(sv) && /free pick/.test(sv)); }
  await m.click('[data-paybuy="25"]'); pay = await payTxt();
  check("buy-in chips change the dollars", pay[0].includes("$500") && pay[2].includes("$150"), pay[0]);
  check("the Rules page does not mention upkeep", !/upkeep/i.test(await m.$eval("#payouts", (e) => e.textContent)));
  const pw = await m.evaluate(() => document.documentElement.scrollWidth);
  check("payouts have no sideways scroll on a phone", pw <= 390, String(pw));
  const tw = await m.$eval("#payouts .tablewrap", (e) => e.scrollWidth - e.clientWidth);
  check("payout table fits a phone without scrolling", tw <= 0, String(tw));
  await m.click('[data-paybuy="100"]');
  await m.locator("#payouts").screenshot({ path: "dev/test-payouts.png" });
  await m.evaluate(() => (location.hash = "#survivor")); await m.waitForTimeout(300);
  check("survivor board fills in", (await m.textContent("#v-survivor")).includes("MIA"));
  await m.evaluate(() => (location.hash = "#rules")); await m.waitForTimeout(300);
  check("log shows commissioner actions", (await m.textContent("#logPanel")).includes("Marked week final"));
  // ---- Teams: Polls, Power, ATS ----
  const tgames = { games: {
    1: { id: "1", wk: 9, d: "2026-10-31T19:30:00Z", a: "Florida", h: "Georgia", as: 20, hs: 31, n: false, l: -10.5, t: 48.5 },
    2: { id: "2", wk: 9, d: "2026-10-31T23:30:00Z", a: "LSU", h: "Alabama", as: 27, hs: 24, n: false, l: -3, t: 51.5 },
    3: { id: "3", wk: 1, d: "2026-08-30T17:00:00Z", a: "Austin Peay", h: "Georgia", as: 3, hs: 45, n: false, l: null, t: null },
  }, weeksDone: [1, 9], backfilledAt: "2026-10-29T18:00:00Z", updatedAt: "2026-10-29T18:00:00Z" };
  await pg.query("insert into kv (key, value) values ('teamGames', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(tgames)]);
  const reddit = { asOf: "Week 9", stamp: "2026-w9", source: "r/CFB poll", teams: [{ rank: 1, team: "Georgia", pts: 7000, fpv: 200, prev: 3 }, { rank: 2, team: "Miami", pts: 6800, fpv: 50, prev: 1 }, { rank: 3, team: "Tulane", pts: 900, fpv: 0, prev: "NR" }], others: [{ team: "UTSA", pts: 361 }] };
  await pg.query("update kv set value = jsonb_set(value, '{reddit}', $1::jsonb) where key = 'rankings'", [JSON.stringify(reddit)]);
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  await m.evaluate(() => (location.hash = "#rankings")); await m.waitForTimeout(400);
  const segs = await m.locator("#v-rankings [data-rank]").allTextContents();
  check("Teams has Polls, Power, ATS, Conferences, Matchup", segs.join(",") === "Polls,Power,ATS,Confs,Matchup", segs.join(","));
  {
    // Conference standings (item 64): ESPN's tables from kv confStandings, through the teams part.
    const row = (team, cw, cl, ow, ol) => ({ team, conf: { w: cw, l: cl }, cpf: 100, cpa: 90, all: { w: ow, l: ol }, pf: 300, pa: 200, home: "5-0", away: "3-2", streak: "W1" });
    const cs = { at: "2026-11-17T12:00:00Z", asOf: "Nov 17, 2026", source: "ESPN", confs: [
      { name: "FBS Independents", abbr: "IND", teams: [{ ...row("Notre Dame", 0, 0, 8, 2), conf: null }] },
      { name: "Southeastern Conference", abbr: "SEC", teams: [row("Georgia", 6, 1, 9, 1), row("Alabama", 5, 2, 8, 2), row("LSU", 5, 2, 7, 3)] },
      { name: "American Conference", abbr: "AAC", teams: [row("Tulane", 5, 1, 8, 2), row("UTSA", 5, 1, 8, 2)] }] };
    await pg.query("insert into kv (key, value) values ('confStandings', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(cs)]);
    await m.evaluate(async () => { const T = window.tpRecap; T.state.teamGames = null; T.state.rankView = "confs"; T.render(); });
    await m.waitForSelector("#v-rankings details.cfd"); await m.waitForTimeout(200);
    const cv = await m.evaluate(() => ({ heads: [...document.querySelectorAll("#v-rankings h3.csth")].map((e) => e.textContent),
      sec: [...document.querySelectorAll("#v-rankings table.cst")][0] ? [...[...document.querySelectorAll("#v-rankings table.cst")][0].querySelectorAll("tbody [data-steam]")].map((b) => b.dataset.steam) : [],
      cells: (document.querySelector('#v-rankings table.cst [data-steam="Georgia"]') || {}).closest ? [...document.querySelector('#v-rankings table.cst [data-steam="Georgia"]').closest("tr").querySelectorAll("td")].slice(1).map((td) => td.textContent).join("|") : "" }));
    check("Conferences shows one ESPN table per conference, in ESPN's order", cv.heads.join(",") === "Southeastern Conference,American Conference,FBS Independents" && cv.sec.join(",") === "Georgia,Alabama,LSU", JSON.stringify(cv));
    check("a standings row shows conference and overall W-L, Pct, PF, PA, home, away", cv.cells === "6-1|.857|100|90|9-1|.900|300|200|5-0|3-2", cv.cells);
    if (process.env.SHOT) { await m.locator("#v-rankings").screenshot({ path: process.env.SHOT + "/confs.png" }); await m.evaluate(() => { document.querySelector('#v-rankings details.cfd').open = true; }); await m.waitForTimeout(100); await m.locator("#v-rankings").screenshot({ path: process.env.SHOT + "/confs-open.png" }); await m.evaluate(() => { document.querySelector('#v-rankings details.cfd').open = false; }); await m.waitForTimeout(100); }
    const folded = await m.evaluate(() => ({ n: document.querySelectorAll("#v-rankings details.cfd").length, open: document.querySelectorAll("#v-rankings details.cfd[open]").length, lead: (document.querySelector('#v-rankings details.cfd[data-cf="Southeastern Conference"] .cflead') || {}).textContent || "" }));
    check("every conference starts folded, with its leader on the closed row", folded.n === 3 && folded.open === 0 && /6-1/.test(folded.lead), JSON.stringify(folded));
    await m.click('#v-rankings details.cfd[data-cf="Southeastern Conference"] > summary'); await m.waitForTimeout(150);
    await m.evaluate(() => window.tpRecap.render()); await m.waitForTimeout(150);
    check("an opened conference stays open across a redraw", await m.evaluate(() => document.querySelector('#v-rankings details.cfd[data-cf="Southeastern Conference"]').open && !document.querySelector('#v-rankings details.cfd[data-cf="American Conference"]').open));
    check("independents sit last, grayed, with no conference columns", await m.evaluate(() => { const t = [...document.querySelectorAll("#v-rankings table.cst")].pop(); return t.classList.contains("ind") && t.querySelector("tbody td.gl").textContent === "–" && !!t.querySelector('[data-steam="Notre Dame"]'); }));
    await m.selectOption("#cfConf", "American Conference"); await m.waitForTimeout(200);
    const fl = await m.evaluate(() => [...document.querySelectorAll("#v-rankings h3.csth")].map((e) => e.textContent).join(","));
    check("the Confs conference filter works from the list itself, opened", fl === "American Conference" && await m.evaluate(() => document.querySelector('#v-rankings details.cfd[data-cf="American Conference"]').open), fl);
    await m.selectOption("#cfConf", ""); await m.waitForTimeout(200);
    await m.click('#v-rankings table.cst [data-steam="Alabama"]'); await m.waitForTimeout(200);
    check("tapping a team opens its card under its conference", (await m.locator("#v-rankings .sdet").count()) === 1);
    await m.click('#v-rankings table.cst [data-steam="Alabama"]'); await m.waitForTimeout(150);
    const note = await m.evaluate(() => { const d = document.querySelector('#v-rankings details.info[data-info="confs"]'); return d ? d.textContent : ""; });
    check("Conferences says ties are not broken by conference rules", /not official/.test(note), note.slice(0, 120));
    await m.evaluate(() => { window.tpRecap.state.rankView = "ats"; window.tpRecap.render(); });
    await m.waitForSelector("#statConf"); const opt = await m.evaluate(() => [...document.querySelectorAll("#statConf option")].map((o) => o.value).find((v) => v));
    await m.selectOption("#statConf", opt); await m.waitForTimeout(200);
    const atsOk = await m.evaluate((o) => document.querySelector("#statConf").value === o && document.activeElement.id !== "statConf", opt);
    check("picking a conference in the Teams filter redraws (the select lets go of focus)", atsOk, opt);
    await m.selectOption("#statConf", ""); await m.waitForTimeout(150);
    await m.evaluate(() => { window.tpRecap.state.rankView = "polls"; window.tpRecap.render(); });
  }
  const rec = await m.evaluate(() => { const { state, suRec } = window.tpRecap; const R = state.rankings || {}; const t = ((R.ats && R.ats.teams) || []).find((x) => x.su) || ((R.ap && R.ap.teams) || []).find((x) => x.record); return t ? { team: t.team, want: t.su || t.record, got: suRec(t.team) } : null; });
  check("the pick card record reads the ATS list, else the AP poll", !rec || rec.got === rec.want, JSON.stringify(rec));
  await m.evaluate(() => { window.tpRecap.state.rankView = "polls"; window.tpRecap.render(); });
  const inf = await m.evaluate(async () => { const d = document.querySelector('#v-rankings details.info[data-info="polls"]'); if (!d) return "missing"; const shut = !d.open; d.open = true; await new Promise((r) => setTimeout(r, 50)); window.tpRecap.render(); const d2 = document.querySelector('#v-rankings details.info[data-info="polls"]'); const kept = !!(d2 && d2.open); d2.open = false; await new Promise((r) => setTimeout(r, 50)); return shut && kept ? "ok" : JSON.stringify({ shut, kept }); });
  check("long notes sit behind an info button that stays open on redraw", inf === "ok", inf);
  check("Polls lists teams from all three polls", (await m.locator('#v-rankings [data-steam="Tulane"]').count()) === 1 && (await m.locator("#v-rankings .g-pol[data-steam]").count()) >= 26);
  await m.click('[data-tsort="polls:rc"]'); await m.waitForTimeout(200);
  check("sorting by r/CFB puts its #1 first", (await m.getAttribute("#v-rankings .g-pol[data-steam] >> nth=0", "data-steam")) === "Georgia");
  await m.click('[data-steam="Georgia"]'); await m.waitForTimeout(200);
  let det = await m.textContent(".sdet");
  check("team card shows polls, record, FCS game, and cover", det.includes("r/CFB 1") && det.includes("2-0") && det.includes("1 FCS game") && det.includes("Covered") && det.includes("no line"), det.slice(0, 240));
  check("team card splits the record vs today's SP+ top 5, 15, and 25", /vs SP\+ today.*Top 5 \d+-\d+ · Top 15 \d+-\d+ · Top 25 \d+-\d+/.test(det), det.slice(0, 400));
  let sw = await m.evaluate(() => document.documentElement.scrollWidth);
  check("Polls has no sideways scroll on a phone", sw <= 390, String(sw));
  await m.click('[data-rank="power"]'); await m.waitForTimeout(200);
  check("Power opens on ratings", (await m.locator("#v-rankings .g-rat[data-steam]").count()) > 100);
  await m.click('[data-pmode="scoring"]'); await m.waitForTimeout(200);
  check("Power scoring lists FBS teams from the game log", (await m.locator("#v-rankings .g-sco[data-steam]").count()) === 4, String(await m.locator("#v-rankings .g-sco[data-steam]").count()));
  await m.click('[data-tsort="scoring:pag"]'); await m.waitForTimeout(200);
  check("sorting by PA puts the best defense first", (await m.getAttribute("#v-rankings .g-sco[data-steam] >> nth=0", "data-steam")) === "Georgia");
  sw = await m.evaluate(() => document.documentElement.scrollWidth);
  check("Power has no sideways scroll on a phone", sw <= 390, String(sw));
  await m.click('[data-rank="ats"]'); await m.waitForTimeout(200);
  const atsText = await m.textContent("#v-rankings");
  check("ATS falls back to season records when many games lack a line", atsText.includes("Season records come from") && atsText.includes("33% of logged games"), atsText.slice(0, 300));
  await pg.query("update kv set value = jsonb_set(value, '{games,3,l}', '-40') where key = 'teamGames'");
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#rankings")); await m.waitForTimeout(400);
  await m.click('[data-rank="ats"]'); await m.waitForTimeout(400);
  const atsRow = await m.textContent('#v-rankings .g-ats[data-steam="Georgia"]');
  check("ATS uses the game log when every game has a line", (await m.textContent("#v-rankings")).includes("closing lines from ESPN") && atsRow.includes("2-0+1.3"), atsRow);
  sw = await m.evaluate(() => document.documentElement.scrollWidth);
  check("ATS has no sideways scroll on a phone", sw <= 390, String(sw));
  // ---- Matchup preview (item 39) ----
  const hfa = await m.evaluate(() => { const { hfaOf, muProject } = window.tpMatchup;
    const C = { sp: { Texas: { rating: 20 }, Purdue: { rating: 2 } }, fpi: { Texas: { rating: 15 }, Purdue: { rating: 5 } }, vsin: {} };
    return { olemiss: hfaOf("Ole Miss"), uconn: hfaOf("UConn"), pitt: hfaOf("Pittsburgh"), mioh: hfaOf("Miami (OH)"), rice: hfaOf("Rice"), umass: hfaOf("UMass"),
      neutral: muProject(C, "Texas", "Purdue", "n").map((x) => x.m), purdueHome: muProject(C, "Texas", "Purdue", "h").map((x) => x.m), texasHome: muProject(C, "Texas", "Purdue", "a").map((x) => x.m) }; });
  check("home field uses VSiN's team values, 2 by default", hfa.olemiss === 3.5 && hfa.uconn === 3 && hfa.pitt === 2.5 && hfa.mioh === 3.5 && hfa.rice === 2 && hfa.umass === 1, JSON.stringify(hfa));
  check("model spreads: ratings gap plus home field, none when neutral, missing ratings stay empty", hfa.neutral.join() === "-18,-10," && hfa.purdueHome.join() === "-17,-9," && hfa.texasHome.join() === "-21.5,-13.5,", JSON.stringify(hfa));
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(300);
  const muLink = await m.evaluate(() => { const b = document.querySelector("#v-picks .mulink"); if (!b) return null; const { state } = window.tpRecap; const w = state.weeks[state.config.currentWeek]; const g = w.games.find((x) => x.id === b.dataset.mu); return { id: b.dataset.mu, away: g.away, home: g.home, neutral: !!g.neutral }; });
  check("each game on Picks has a Matchup link", !!muLink && (await m.locator("#v-picks .mulink").count()) >= 1, JSON.stringify(muLink));
  if (muLink) {
    await m.click(`#v-picks .mulink[data-mu="${muLink.id}"]`); await m.waitForTimeout(400);
    const mu = await m.evaluate(() => ({ hash: location.hash, seg: (document.querySelector('#v-rankings [data-rank="matchup"]') || {}).ariaPressed || document.querySelector('#v-rankings [data-rank="matchup"]').getAttribute("aria-pressed"),
      a: document.querySelector("#muA").value, h: document.querySelector("#muH").value, site: (document.querySelector('#v-rankings [data-musite][aria-pressed="true"]') || {}).dataset.musite,
      text: document.querySelector("#v-rankings").textContent, back: !!document.querySelector("[data-muback]") }));
    check("the link opens Matchup with both teams and the home team filled in", mu.hash === "#rankings" && mu.seg === "true" && mu.site === (muLink.neutral ? "n" : "h") && mu.back, JSON.stringify({ ...mu, text: undefined }));
    check("Matchup shows each model, the betting line, the Computer, and side by side", ["SP+", "FPI", "VSiN", "Betting line", "Side by side", "Home field", "SP+ rank by week"].every((x) => mu.text.includes(x)), mu.text.slice(0, 400));
    await m.click('[data-musite="n"]'); await m.waitForTimeout(150);
    const mu2 = await m.textContent("#v-rankings");
    check("changing home field off the real site asks to match it before comparing to the line", muLink.neutral || (mu2.includes("Neutral site: no home field added.") && mu2.includes("to compare with the betting line")), mu2.slice(0, 300));
    await m.click("[data-muswap]"); await m.waitForTimeout(150);
    check("swap trades the two teams", (await m.inputValue("#muA")) === mu.h && (await m.inputValue("#muH")) === mu.a);
    sw = await m.evaluate(() => document.documentElement.scrollWidth);
    check("Matchup has no sideways scroll on a phone", sw <= 390, String(sw));
    await m.selectOption("#muA", "Rice"); await m.waitForTimeout(150);
    check("picking a team by hand starts a new matchup with no back link", (await m.inputValue("#muA")) === "Rice" && !(await m.locator("[data-muback]").count()));
  }
  const width = await m.evaluate(() => document.documentElement.scrollWidth);
  check("no sideways scroll on a phone", width <= 390, String(width));
  await m.evaluate(() => (location.hash = "#profile")); await m.waitForTimeout(300);
  check("profile shows own number only", (await m.textContent("#v-profile")).includes("(214) 555-0123"));
  const bg = () => m.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const lightBg = await bg();
  await m.click('[data-theme-set="dark"]'); await m.waitForTimeout(150);
  const darkBg = await bg();
  check("Dark choice switches the page to dark colors", (await m.getAttribute("html", "data-theme")) === "dark" && darkBg !== lightBg, lightBg + " -> " + darkBg);
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  check("Dark choice stays after a reload", (await m.getAttribute("html", "data-theme")) === "dark");
  await m.evaluate(() => (location.hash = "#profile")); await m.waitForTimeout(300);
  check("Profile shows the saved choice", (await m.getAttribute('[data-theme-set="dark"]', "aria-pressed")) === "true");
  await m.click('[data-theme-set="auto"]'); await m.waitForTimeout(150);
  check("Auto hands the choice back to the device", (await m.getAttribute("html", "data-theme")) === null && (await bg()) === lightBg);
  const mstate = await m.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("players never receive phone numbers", !JSON.stringify(mstate.players).includes("5550100") && !mstate.logins);
  check("players never receive sheet status", !mstate.sheetStatus);
  const adminTry = await m.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "addPlayer", phone: "2145559999" }) }).then((r) => r.status));
  check("players cannot use commissioner actions", adminTry === 403);
  // ---- rival, what you need, your week, Iron Man, chip, line moved: a made-up league drawn on the page ----
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  const race = await m.evaluate(() => {
    const { state, rivalOf, raceFacts, yourWeek, ironOf, ironSeasons, realStats, survNeeded, renderPicks, missingItems, renderRecap, render } = window.tpRecap;
    const me = state.uid; const base = Object.values(state.weeks)[0];
    const games = [1, 2, 3, 4].map((n, i) => ({ id: "x" + n, slot: n, away: "Florida", awayRank: 99, home: "Georgia", homeRank: 99, homeLine: -3.5, kickoff: new Date(Date.now() - 86400e3 + i * 1000).toISOString(), neutral: false }));
    const past = new Date(Date.now() - 864e5).toISOString(), soon = new Date(Date.now() + 864e5).toISOString();
    const homeWin = { away: 10, home: 20, final: true, void: false }, awayWin = { away: 20, home: 10, final: true, void: false };
    const all = (s) => Object.fromEntries(games.map((g) => [g.id, s]));
    for (const k of Object.keys(state.weeks)) { delete state.weeks[k]; delete state.reveals[k]; }
    state.names.a = "Ann Lee"; state.names.b = "Bob Ray"; state.names.c = "Cal Poe";
    const wk = (id, week, status, deadline, results) => { state.weeks[id] = { id, season: 2026, week, status, deadline, games, results, scored: true }; };
    wk("2026-w20", 20, "final", past, all(homeWin));
    state.reveals["2026-w20"] = { excluded: [], players: {
      a: { sel: all("home"), lock: "x1", tb: 30, surv: { g: "x1", s: "home", team: "Georgia" } }, b: { sel: all("home"), tb: 30, surv: { g: "x1", s: "home", team: "Georgia" } }, [me]: { sel: { ...all("home"), x4: "away" }, tb: 30, surv: { g: "x1", s: "away", team: "Florida" } }, c: { sel: { x1: "away" }, tb: 30 } } };
    state.config = { ...state.config, season: 2026, currentWeek: "2026-w21", survivorStart: "2026-w20", survivorEnd: "2099-01-01T00:00:00Z" };
    wk("2026-w21", 21, "locked", past, { x1: homeWin, x2: awayWin });
    state.reveals["2026-w21"] = { excluded: [], players: { a: { sel: all("home"), lock: "x1", tb: 30 }, b: { sel: all("home"), tb: 30 }, [me]: { sel: all("away"), lock: "x3", tb: 30 }, c: { sel: all("home"), tb: 30 } } };
    const out = {};
    out.leaderRival = rivalOf("a", "2026-w21"); out.myRival = rivalOf(me, "2026-w21"); out.bRival = rivalOf("b", "2026-w21");
    out.locked = raceFacts("2026-w21");
    games.forEach((g) => (g.modelLine = -6)); renderPicks(); out.vs = ((document.querySelector("#v-picks .vsbox") || {}).textContent || ""); window.__vsHtml = (document.querySelector("#v-picks .notices") || {}).outerHTML || ""; games.forEach((g) => delete g.modelLine);
    out.noRivalFirstWeek = rivalOf(me, "2026-w20");
    state.weeks["2026-w21"].results = { ...all(homeWin), x3: awayWin };
    state.weeks["2026-w21"].status = "final";
    out.yw = (({ w, l, pts, place, was, now, rival, best, worst }) => ({ w, l, pts, place, was, now, rival, best: best && best.g.id, worst: worst && worst.g.id }))(yourWeek("2026-w21"));
    state.recapWeek = "2026-w21"; renderRecap(); out.recap = document.querySelector("#v-recap .yw").textContent;
    out.facts = window.tpRecap.weekFacts("2026-w21").map((f) => f.t); out.allFacts = window.tpRecap.weekFacts("2026-w21", 99).map((f) => f.k); out.factRows = document.querySelectorAll("#v-recap .yw .ywfact").length;
    const D = realStats();
    out.ironMe = ironOf(D, me, 2026); out.ironC = ironOf(D, "c", 2026);
    state.weeks["2026-w20"].results.x2 = { void: true, away: 0, home: 0, final: false };
    state.reveals["2026-w20"].players.c.sel = { x1: "away", x3: "home", x4: "home" };
    state.reveals["2026-w21"].players.c.sel = all("home");
    out.ironVoid = ironOf(realStats(), "c", 2026);
    state.weeks["2026-w21"].confChamp = true;
    { const C = window.tpRecap.champOf("2026-w21"); out.champ = C && { ids: C.champs.map((x) => x.pid), pod: C.podium.length, rk: window.tpRecap.champOf("2026-w20") };
      state.recapWeek = "2026-w21"; renderRecap(); const v = document.querySelector("#v-recap");
      out.champHero = (v.querySelector(".rcchamp") || {}).textContent || ""; out.champFirst = v.firstElementChild && v.firstElementChild.classList.contains("rcchamp");
      out.weekFold = !!v.querySelector("details.rcweek") && !v.querySelector("details.rcweek").open; out.champText = v.textContent;
      const M = window.tpGM.gmModel({ kind: "final", wid: "2026-w21", wk: 21, key: "final:2026-w21" }); out.gm = { title: M.title, champ: M.champ, rows: M.rows.map((r) => r.label) };
      { const R = window.tpRecap; out.belt = (document.createRange().createContextualFragment(R.beltLine()).textContent || ""); out.over = R.seasonOver(2026); out.ctag = C ? R.champTag(C.champs[0].pid) : "";
        state.config.season = 2026; R.renderStandings(); const st = document.querySelector("#v-standings"); const fs = [...st.querySelectorAll(":scope > details.fold")].map((d) => d.dataset.fold);
        { const ks = Object.keys(state.weeks).filter((k) => state.reveals[k] && String(state.weeks[k].season) === "2026").sort(); const champ = C && C.champs[0].pid;
          const svg = document.createRange().createContextualFragment(R.trendChart(ks, Object.keys(state.names), champ)); const dot = svg.querySelector("circle.dot"); const y1 = svg.querySelector("line.gl");
          out.trendTop = !!dot && !!y1 && Math.abs(+dot.getAttribute("cy") - +y1.getAttribute("y1")) < 0.01; }
        out.order = fs.indexOf("season") > -1 && fs.indexOf("week") > fs.indexOf("season"); out.medals = st.querySelectorAll("table.szt .medal").length; out.wkHead = (st.querySelector('details[data-fold="week"] summary') || {}).textContent || ""; }
      const cv = document.createElement("canvas"); out.gmH = Math.ceil(window.tpGM.gmDraw(cv.getContext("2d"), M, 0)); out.gmMax = window.tpGM.GM_MAXH; }
    { const R = window.tpRecap; out.off = R.offSeason(); const f = document.createRange().createContextualFragment(R.offPanel()); out.offTxt = f.textContent; out.offPod = f.querySelectorAll(".offpod li").length;
      renderPicks(); out.offPicks = !!document.querySelector("#v-picks .offhero") && !document.querySelector("#v-picks .game"); }
    // Postseason tab bar (1.79): bracket, bowls, standings first; Picks, Recap, Survivor, and finished contests leave.
    { const H = window.tpHide, was = { b: state.bracket, w: state.bowls, a: state.awards, n: state.armynavy, o: state.isOwner, h: location.hash };
      const tabs = () => [...document.querySelectorAll("nav.tabs a")].filter((x) => !x.hidden).map((x) => x.dataset.v);
      const C = (done) => ({ season: 2026, champs: done ? { 2026: ["a"] } : {}, res: {}, lock: new Date(0).toISOString() });
      state.bracket = { ...C(false), lock: new Date(Date.now() + 36e5).toISOString(), open: true, field: ["Georgia", "Utah", "Notre Dame", "Wake Forest", "Texas", "Tennessee", "Miami", "BYU", "Indiana", "Texas Tech", "Iowa", "Boise State"], mine: { picks: {} }, n: 0, tbMax: 200 };
      state.bowls = { ...C(false), open: false, picks: 10, tbMax: 200, games: [], tbId: null, mine: { sel: {} }, n: 0, sheets: {}, bot: null };
      document.querySelector("#bowlsTab").hidden = false;
      state.awards = null; state.armynavy = null; state.isOwner = true; H.psTabs(); out.psOwner = tabs(); state.isOwner = was.o; H.psTabs(); out.ps = tabs();
      history.replaceState(null, "", "#picks"); H.route(); out.psHome = state.view; out.psTiles = [...document.querySelectorAll("#goFoot .gotile")].map((x) => x.getAttribute("href"));
      history.replaceState(null, "", "#recap"); H.route(); out.psRecap = state.view;

      state.bracket = null; state.bowls = null; H.psTabs(); out.psOff = tabs(); out.psOrder = [...document.querySelectorAll("nav.tabs a")].map((x) => x.id).filter((x) => /bowls|po/.test(x)).join();
      Object.assign(state, { bracket: was.b, bowls: was.w, awards: was.a, armynavy: was.n }); document.querySelector("#bowlsTab").hidden = !was.w; H.psTabs(); history.replaceState(null, "", was.h || "#picks"); H.route(); }
    out.ironSeason = ironSeasons(realStats(), "c");
    state.reveals["2026-w21"].players.late = { sel: all("home"), tb: 1 }; state.names.late = "Lou Vee";
    const lateD = realStats(); out.ironLate = ironOf(lateD, "late", 2026); out.ironLateSeason = ironSeasons(lateD, "late");
    // Survivor chip: my pick lost in the first week, so I am out.
    wk("2026-w22", 22, "open", soon, {});
    state.weeks["2026-w22"].games = games.map((g, i) => (i === 0 ? { ...g, pvLine: -2.5 } : g));
    state.config.currentWeek = "2026-w22";
    out.outNeeded = survNeeded("2026-w22"); out.msgs = missingItems(state.weeks["2026-w22"], "2026-w22", { sel: {}, lock: null, tb: null });
    renderPicks();
    out.chips = document.querySelector("#v-picks .cks").textContent; out.picks = document.querySelector("#v-picks").textContent;
    out.notices = [...document.querySelectorAll("#v-picks .notice")].map((n) => [n.querySelector(".nic").textContent || "svg", Math.round(n.getBoundingClientRect().height)]);
    { const sh = document.querySelector("#v-picks .notice.sheets"), cards = document.querySelectorAll("#v-picks .game"); out.sheetsAfterGames = !!(sh && cards.length && (cards[cards.length - 1].compareDocumentPosition(sh) & Node.DOCUMENT_POSITION_FOLLOWING)); }
    // A picker who joins after the run's first week: bench card, no Survivor pick, a bench line in the rookie steps.
    const was = { uid: state.uid, owner: state.isOwner, pickedIn: state.pickedIn, draft: state.draft };
    state.uid = "newbie"; state.isOwner = false; state.pickedIn = []; state.draft = { sel: {}, lock: null, tb: null, surv: null };
    renderPicks();
    out.benchNeeded = survNeeded("2026-w22"); out.bench = (document.querySelector("#survBench") || {}).textContent || ""; out.benchSel = !!document.querySelector("#survSel");
    out.benchRookie = (document.querySelector("#rookie") || {}).textContent || "";
    const view = state.view; state.view = "picks"; render(); out.banRookie = !!document.querySelector("#v-picks .recapban, #v-picks .cdrecap");
    state.pickedIn = ["newbie"]; render(); out.banVet = !!document.querySelector("#v-picks .recapban, #v-picks .cdrecap"); state.view = view;
    state.pickedIn = []; renderPicks(); window.__was = was;
    return out;
  });
  const hash0 = await m.evaluate(() => location.hash);
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(250);
  { const bb = m.locator("#survBench"); await bb.scrollIntoViewIfNeeded(); await bb.screenshot({ path: "dev/test-bench.png" }); }
  check("Picks notices share one look: rival, belt, and sheets in, with sheets in under the games", race.notices.length >= 3 && race.notices.some((n) => n[0] === "\u{1F47F}") && race.notices.some((n) => n[0] === "\u{1F4DD}") && race.sheetsAfterGames, JSON.stringify(race.notices) + " after games: " + race.sheetsAfterGames);
  await m.evaluate(() => { const { state, renderPicks } = window.tpRecap; const keep = { ...window.__was }; Object.assign(state, keep); renderPicks(); document.querySelector("#v-picks .notices").scrollIntoView(); window.scrollBy(0, -20); });
  await m.waitForTimeout(150); await m.screenshot({ path: "dev/test-notices.png" });
  await m.evaluate((h) => { const { state, renderPicks } = window.tpRecap; Object.assign(state, window.__was); renderPicks(); location.hash = h; }, hash0); await m.waitForTimeout(150);
  await m.evaluate(() => { const d = document.createElement("div"); d.id = "vsShot"; d.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:99999;padding:12px;background:var(--bg)"; d.innerHTML = window.__vsHtml; document.body.appendChild(d); });
  await m.locator("#vsShot").screenshot({ path: "dev/test-vsbox.png" }); await m.evaluate(() => document.querySelector("#vsShot").remove());
  check("after the lock, one This week vs box holds the rival, the Computer, and the league lines", /This week vs/.test(race.vs) && /Your rival .*: \d+\. You: \d+\./.test(race.vs) && /The Computer: \d+\. You: \d+\./.test(race.vs) && /League \d+-\d+ \(\d+\.\d%\), the Computer \d+-\d+/.test(race.vs), race.vs);
  check("the leader's rival is the picker right behind", race.leaderRival === "b", JSON.stringify(race));
  check("rivals pair up from the top: 1st and 2nd have each other, 3rd pairs with 4th", race.myRival === "c" && race.bRival === "a" && race.leaderRival === "b", JSON.stringify([race.myRival, race.bRival]));
  check("no rival before there are standings", race.noRivalFirstWeek === null);
  check("What you need reads the live week", /back of the lead with 2 games left\. You are tied for 2nd\..* You can still score up to \d+ points?\./.test(race.locked.need) && /^Your rival .*: \d+\. You: \d+\.$/.test(race.locked.rival), JSON.stringify(race.locked));
  check("Your week has record, best pick, worst beat, and rank move", race.yw.w === 1 && race.yw.l === 3 && race.yw.best === "x3" && race.yw.was != null && race.yw.now != null && !!race.yw.worst, JSON.stringify(race.yw));
  check("Your week shows up to two personal facts, picked from the pool", race.facts.length === 2 && race.factRows === 2 && race.allFacts.includes("wolf") && race.allFacts.includes("crowd") && race.allFacts.includes("rival") && /Lone wolf/.test(race.facts[0]), JSON.stringify([race.facts, race.allFacts]));
  check("the season finale crowns a champion once Conference Champion Week is final, and not before", !!race.champ && race.champ.ids.length >= 1 && race.champ.rk === null && race.champ.pod >= 1, JSON.stringify(race.champ));
  check("in the postseason the tabs lead with Playoff Bracket, Bowl Pick 'Em, Standings, for pickers and the commissioner", race.ps.slice(0, 3).join() === "playoffs,bowls,standings" && race.psOwner.slice(0, 3).join() === "playoffs,bowls,standings" && ![...race.ps, ...race.psOwner].some((x) => ["picks", "recap", "survivor", "awards", "armynavy"].includes(x)), race.ps.join() + " | " + race.psOwner.join());
  check("in the postseason the site opens on the bracket, no tile links to a hidden tab, and a Recap link still works", race.psHome === "playoffs" && race.psTiles.length > 0 && !race.psTiles.some((x) => /picks|recap|survivor/.test(x)) && race.psRecap === "recap", race.psHome + " " + race.psTiles.join());
  check("with no contest left, Picks and Recap come back and the tab order resets", race.psOff.includes("picks") && race.psOff.includes("recap") && race.psOrder === "bowlsTab,poTab", race.psOff.join());
  check("once the season is over, Picks shows the final podium, a note for next year, and no sheet", race.off && race.offPicks && race.offPod === 3 && /That's A Wrap On 2026/.test(race.offTxt) && /Final Standings · Season Recap/.test(race.offTxt) && /🥇/.test(race.offTxt) && /In 2027 the stakes are real/.test(race.offTxt) && /enters 2027 as the champ to beat/.test(race.offTxt), race.offTxt);
  check("the finale Recap leads with the champion and folds the week closed", race.champFirst && /Season Champion/.test(race.champHero) && race.weekFold && /Final standings/.test(race.champText) && !/undefined|NaN/.test(race.champText), race.champHero);
  check("the finale GroupMe card crowns the champ and fits an iPhone screen", /champion/.test(race.gm.title) && race.gm.champ && race.gm.champ.name && race.gmH <= race.gmMax && !race.gm.rows.includes("Hot week") && !/undefined|NaN/.test(JSON.stringify(race.gm)), JSON.stringify([race.gm, race.gmH]));
  check("Rank by week ends with the champion at No. 1, the same rank as Standings", race.trendTop === true, String(race.trendTop));
  check("the last belt of the season goes back on the shelf", /final belt holder of 2026/.test(race.belt) && /shelf/.test(race.belt) && !/take it/.test(race.belt), race.belt);
  check("a final season shows medals, the season table above the week board, and the champion mark", race.over && race.order && race.medals >= 1 && /Conference Champion Week/.test(race.wkHead) && /2026/.test(race.ctag), JSON.stringify([race.over, race.order, race.medals, race.wkHead, race.ctag]));
  check("Your week shows at the top of the Recap", /Your week/.test(race.recap) && /Best pick/.test(race.recap) && /Worst beat/.test(race.recap) && /Season rank/.test(race.recap), race.recap);
  check("Iron Man holds with every pick in", race.ironMe && race.ironMe.weeks === 2 && race.ironMe.full, JSON.stringify(race.ironMe));
  check("a missed game ends Iron Man", race.ironC === null);
  check("a void game does not count against Iron Man", !!race.ironVoid, JSON.stringify(race.ironVoid));
  check("a full season counts once Conference Champion Week is final", race.ironSeason === 1, String(race.ironSeason));
  check("a late joiner holds the status but not the full season", race.ironLate && !race.ironLate.full && race.ironLateSeason === 0, JSON.stringify(race.ironLate));
  check("a late joiner gets the Survivor bench card instead of a pick", race.bench.includes("On the bench this run") && race.bench.includes("You're in for the next run") && !race.benchSel && race.benchNeeded === false, JSON.stringify([race.bench, race.benchSel, race.benchNeeded]));
  check("the recap banner waits until a rookie's first save", race.banRookie === false && race.banVet === true, JSON.stringify([race.banRookie, race.banVet]));
  check("a late joiner's first sheet steps say they sit Survivor out", race.benchRookie.includes("Survivor: you sit this run out") && !race.benchRookie.includes("Make your Survivor pick"), race.benchRookie);
  check("a picker who is out gets no Survivor chip or warning", race.outNeeded === false && !/Surv/.test(race.chips) && !race.msgs.some((x) => /survivor/i.test(x)), race.chips + " | " + race.msgs.join(" "));
  check("a moved line shows its tag while picks are open", /Line moved: UGA -3\.5, was -2\.5 in the preview\./.test(race.picks.replace(/−/g, "-")), race.picks.slice(0, 400));

  // ---- tab tiles: on Picks only since Nov 12 (V10) ----
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#picks")); await m.waitForSelector("#goFoot .gotile");
  // Award Watch (item 65) is a one-off contest tab with no tile, so it is left out of the tile count.
  const tabs = (await m.$$eval("nav.tabs a", (a) => a.filter((x) => !x.hidden).map((x) => x.getAttribute("href")))).filter((x) => x !== "#awards");
  check("pickers have 9 stock tabs and no Commish", tabs.length === 9 && !tabs.includes("#commish"), JSON.stringify(tabs));
  const tileMiss = [];
  for (const t of tabs) {
    await m.evaluate((h) => (location.hash = h), t); await m.waitForTimeout(80);
    const got = await m.$$eval("#goFoot .gotile", (a) => a.map((x) => x.getAttribute("href")));
    const want = 8;
    if (got.length !== want || got.includes(t) || (want && !tabs.filter((x) => x !== t).every((x) => got.includes(x)))) tileMiss.push(t + ":" + got.join(","));
  }
  check("every standing tab links to the other 8 tabs and never to itself", tileMiss.length === 0, tileMiss.join(" | "));
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(100);
  check("the tiles sit below the sheet and are not warnings", await m.evaluate(() => { const t = document.querySelector(".gotiles"), b = document.querySelector(".savebar"); return !t.closest(".warn,.savebar") && (!b || !!(b.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING)) }));
  check("the tiles add no sideways scroll on a phone", (await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await m.locator(".gotile[href='#rules']").scrollIntoViewIfNeeded(); await m.click(".gotile[href='#rules']"); await m.waitForTimeout(150);
  check("a tile opens its tab at the top of the page", (await m.isVisible("#v-rules")) && (await m.evaluate(() => scrollY)) === 0);
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(100);
  await c.evaluate(() => (location.hash = "#picks")); await c.waitForSelector("#goFoot .gotile");
  await m.evaluate(() => (location.hash = "#awards")); await m.waitForTimeout(100);
  check("the Awards tab has no tiles", (await m.locator("#goFoot .gotile").count()) === 0);
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(100);
  check("the commissioner's tiles never link to Commish", !(await c.locator("#goFoot .gotile[href='#commish']").count()));
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(150);
  check("the Commish tab has no tiles", (await c.locator("#goFoot .gotile").count()) === 0);

  // ---- Demo tab (commissioner only) ----
  check("pickers never see the Demo tab", !(await m.isVisible("#demoTab")));
  await m.evaluate(() => (location.hash = "#demo")); await m.waitForTimeout(150);
  check("a picker sent to #demo lands on Picks", (await m.isVisible("#v-picks")) && !(await m.isVisible("#v-demo")));
  await m.evaluate(() => (location.hash = "#picks"));
  check("the commissioner sees the Demo tab", await c.isVisible("#demoTab"));
  await c.evaluate(() => (location.hash = "#demo")); await c.waitForSelector("#v-demo [data-demo]");
  check("the Demo tab has no tiles", (await c.locator("#goFoot .gotile").count()) === 0);
  await c.click('[data-demo="seal-good"]'); await c.waitForSelector("#reveal.sealed");
  check("the big week demo opens the sealed sheet with 10 picks, field goal last", (await c.locator("#reveal .seal").count()) === 10 && (await c.locator("#reveal .seal").last().getAttribute("class")).includes("fg"));
  await c.click("[data-sealall]"); await c.waitForTimeout(1600);
  { const sum = await c.textContent("#sealSum"); check("the big week demo ends 8-2 with the belt and a hot week", /8-2/.test(sum) && /belt/.test(sum) && /Hot week/.test(sum), sum); }
  check("the field goal moment shows on the demo", /good/i.test(await c.textContent("#sealHead")));
  await c.click("[data-rvclose]"); await c.waitForTimeout(150);
  await c.click('[data-demo="seal-rough"]'); await c.waitForSelector("#reveal.sealed"); await c.click("[data-sealall]"); await c.waitForTimeout(1600);
  { const sum = await c.textContent("#sealSum"); check("the rough week demo ends 3-7 with no belt", /3-7/.test(sum) && !/belt/.test(sum), sum); }
  await c.click("[data-rvclose]"); await c.waitForTimeout(150);
  await c.click('[data-demo="live-fg"]'); await c.waitForSelector("#reveal");
  check("the live field goal demo shows the field goal card", /good/i.test(await c.textContent("#reveal h2")));
  await c.click("[data-rvclose]"); await c.waitForTimeout(150);
  await c.click('[data-demo="seal-real"]'); await c.waitForTimeout(300);
  check("replay my week opens the reveal or explains why not", (await c.locator("#reveal").count()) === 1 || /No (final week|graded)/.test(await c.textContent("body")));
  if (await c.locator("#reveal [data-rvclose]").count()) await c.click("#reveal [data-rvclose]");
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(150);

  // ---- emoji quick row ----
  const quickRow = async () => { await m.evaluate(() => (location.hash = "#profile")); await m.waitForSelector("#v-profile .emgrid"); return (await m.$$eval("#v-profile .emgrid", (g) => [...g[0].children].map((b) => b.textContent.trim()))); };
  const qa = await quickRow();
  await m.locator("#v-profile .emgrid").first().locator("button").nth(3).click(); await m.waitForTimeout(100);
  const qa2 = await quickRow();
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  const qb = await quickRow();
  check("the quick row holds still while a picker chooses", qa.join() === qa2.join());
  check("the quick row keeps all 20 emojis in a new order on each load", qa.length === 20 && qb.length === 20 && [...qa].sort().join() === [...qb].sort().join() && qa.join() !== qb.join(), qa.join("") + " / " + qb.join(""));
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(100);

  // ---- Bowl Pick 'em, the real contest (item 3, Dec 8) ----
  await pg.query("delete from kv where key = 'bowls'");
  const bwAdm = (body) => c.evaluate((b) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json().then((j) => ({ s: r.status, j }))), body);
  const bwOpenR = await bwAdm({ action: "bowls", lock: new Date(Date.now() + 4 * 864e5).toISOString() });
  check("the commissioner can set the bowl lock", bwOpenR.s === 200, JSON.stringify(bwOpenR));
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  check("pickers see the Bowl Pick 'Em tab once the contest is open", await m.isVisible("#bowlsTab") && (await m.textContent("#bowlsTab")).trim() === "Bowl Pick 'Em");
  check("contest tabs run Award Watch, Army-Navy, Bowl Pick 'Em, Playoff Bracket, right after Picks", await m.evaluate(() => { const a = [...document.querySelectorAll("nav.tabs a")].map((x) => x.id); const i = a.indexOf("picksTab"); return ["awTab", "anTab", "bowlsTab", "poTab"].every((id, k) => a.indexOf(id) === i + 1 + k); }));
  check("the Bowls tab has a red dot until the sheet is complete", await m.evaluate(() => document.querySelector("#bowlsTab").classList.contains("hot")));
  await m.evaluate(() => (location.hash = "#bowls")); await m.waitForSelector("#v-bowls .game");
  check("the contest lists 36 bowls and no Celebration Bowl", (await m.locator("#v-bowls .game").count()) === 36 && !(await m.textContent("#v-bowls .bwlist")).includes("Celebration"));
  check("every bowl has an emoji and its own name color", await m.evaluate(() => { const n = [...document.querySelectorAll("#v-bowls .bwname")]; return n.length === 36 && n.every((x) => /^\S+ /.test(x.textContent) && x.style.getPropertyValue("--bc").startsWith("var(--bc-")); }));
  check("the tiebreaker bowl is pinned first", (await m.locator("#v-bowls .bwlist > .game").first().getAttribute("class")).includes("tbgame"));
  check("bowls group under date headers", (await m.locator("#v-bowls .bwday").count()) >= 10);
  check("the Bowls tab has no tiles", (await m.locator("#goFoot .gotile").count()) === 0);
  check("the Computer's bowl picks stay hidden before the lock", !(await m.textContent("#v-bowls")).includes("Computer") || !(await m.evaluate(() => !!window.tpRecap.state.bowls.bot)));
  const bwSides = () => m.locator('#v-bowls .side[data-bws="a"]');
  await m.locator("#v-bowls .flagbtn").nth(2).click();
  check("a field goal needs a pick first", (await m.getAttribute("#v-bowls .flagbtn >> nth=2", "aria-pressed")) === "false");
  await bwSides().nth(0).click();
  check("each pick shows a white count", (await m.textContent("#toast")) === "You have picked 1 of 10 bowls." && (await m.getAttribute("#toast", "class")).includes("info"));
  for (let i = 1; i < 10; i++) { await bwSides().nth(i).click(); await m.waitForTimeout(30); }
  await bwSides().nth(10).click();
  check("the 11th pick warns in yellow", (await m.textContent("#toast")).startsWith("You have 10 bowls") && !(await m.getAttribute("#toast", "class")).includes("info"));
  check("an 11th pick is blocked", (await m.locator('#v-bowls .side[aria-pressed="true"]').count()) === 10 && (await m.textContent("#bwStat")).startsWith("10 of 10"));
  await m.locator("#v-bowls .flagbtn").nth(2).click();
  await m.fill("#bwTb", "55");
  await m.waitForTimeout(900);
  check("a full sheet clears the dot", (await m.textContent("#bwStat")).includes("Sheet complete") && !((await m.getAttribute("#bowlsTab", "class")) || "").includes("hot"));
  const bwSrv = await m.evaluate(() => fetch("/api/state").then((r) => r.json()).then((d) => d.bowls.mine));
  check("the sheet saves on the server as you tap", Object.keys(bwSrv.sel).length === 10 && bwSrv.tb === 55 && !!bwSrv.lock, JSON.stringify(bwSrv));
  const bwBad = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bowls: { sel: { b01: "a", b02: "h" }, lock: "b05" } }) }).then((r) => r.status));
  check("a field goal on an unpicked bowl is refused", bwBad === 400, String(bwBad));
  await m.click('[data-bwf="mine"]');
  check("My picks shows the 10 picks", (await m.locator('#v-bowls .side[aria-pressed="true"]').count()) === 10 && (await m.locator("#v-bowls .game").count()) <= 11);
  await m.click('[data-bwf="all"]');
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#bowls")); await m.waitForSelector("#v-bowls .game");
  check("bowl picks survive a reload, from the server", (await m.locator('#v-bowls .side[aria-pressed="true"]').count()) === 10);
  check("the bowl page adds no sideways scroll on a phone", (await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  const bwLn = await bwAdm({ action: "bowls", g: "b01", line: -6.5, total: 54.5 });
  check("the commissioner can change a line before the lock", bwLn.s === 200, JSON.stringify(bwLn));
  const bwWhole = await bwAdm({ action: "bowls", g: "b01", line: -7 });
  check("a whole number line is refused (half points only)", bwWhole.s === 400);
  const bwEarly = await bwAdm({ action: "bowls", g: "b01", a: 20, h: 30 });
  check("bowl results wait for the lock", bwEarly.s === 409);
  { const G = await c.evaluate(async () => { await window.tpRecap.refresh(true); const T = window.tpRecap, G = window.tpGM; const Q = T.gmQueue().map((x) => x.kind); const M = G.gmModel({ kind: "bw", key: "bw:2026" }); const cv = document.createElement("canvas"); return { Q, title: M.title, h: Math.ceil(G.gmDraw(cv.getContext("2d"), M, 0)), max: G.GM_MAXH, soon: G.gmSoon().map((x) => x.label) }; });
    check("GroupMe lists the Bowl Pick 'em opener and last call, and the opener fits an iPhone screen", G.Q.includes("bw") && G.Q.includes("bwr") && G.title === "Bowl Pick 'em" && G.h <= G.max, JSON.stringify(G));
    check("the Friday card reminds pickers of Bowl Pick 'em", G.soon.includes("Bowl Pick 'em"), JSON.stringify(G.soon)); }
  await bwAdm({ action: "bowls", lock: new Date(Date.now() - 60e3).toISOString() });
  const bwLate = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bowls: { sel: { b01: "a" } } }) }).then((r) => r.status));
  check("the server refuses a bowl save after the lock", bwLate === 423, String(bwLate));
  const bwLnLate = await bwAdm({ action: "bowls", g: "b02", line: -9.5 });
  check("lines cannot change after the lock", bwLnLate.s === 409);
  const mySel = bwSrv.sel, picked = Object.keys(mySel);
  // The first picked bowl covers for the picker; the field goal bowl covers too; one more bowl is void.
  const g1 = picked[0];
  await bwAdm({ action: "bowls", g: g1, ...(mySel[g1] === "a" ? { a: 40, h: 10 } : { a: 10, h: 40 }) });
  await bwAdm({ action: "bowls", g: bwSrv.lock, ...(mySel[bwSrv.lock] === "a" ? { a: 40, h: 10 } : { a: 10, h: 40 }) });
  const bwVoid = await bwAdm({ action: "bowls", g: picked[3], void: true });
  check("the commissioner can void a bowl", bwVoid.s === 200);
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#bowls")); await m.waitForSelector("#v-bowls .bwt");
  const bwTbl = await m.textContent("#v-bowls .bwt");
  check("after the lock, standings show with the Computer unranked", /The Computer/.test(bwTbl) && (await m.locator("#v-bowls .bwt tr", { hasText: "The Computer" }).locator("td").first().textContent()) === "—", bwTbl);
  const myRow = await m.locator("#v-bowls .bwt tr.me td").allTextContents();
  check("a right pick is 1 point and a right field goal is 3", myRow[3] === "4" && myRow[2] === "2-0", JSON.stringify(myRow));
  check("picks are read only after the lock", (await m.locator("#v-bowls .side:not([disabled])").count()) === 0);
  check("every sheet shows after the lock", /\(FG\)/.test(await m.textContent("#v-bowls .bwlist")) && /Void: scores for nobody/.test(await m.textContent("#v-bowls .bwlist")));
  { const G = await c.evaluate(async () => { await window.tpRecap.refresh(true); const M = window.tpGM.gmModel({ kind: "ps", key: "ps:2026-12-20", wid: "2026-12-20", psi: 0 }); const cv = document.createElement("canvas"); return { title: M.title, rows: M.rows.map((r) => r.label), h: Math.ceil(window.tpGM.gmDraw(cv.getContext("2d"), M, 0)), max: window.tpGM.GM_MAXH }; });
    check("the Sunday postseason standings card shows the bowl standings and fits an iPhone screen", G.title === "Postseason standings" && G.rows.some((r) => /Bowl Pick 'em ·/.test(r)) && G.h <= G.max, JSON.stringify(G)); }
  { const L = await c.evaluate(() => { const s = window.tpRecap.state, o = s.bracket; s.bracket = { ...o, lock: "2020-01-01T00:00:00Z", champs: {}, res: { f1: 1, f2: 1, f3: 1, f4: 1 }, picks: {} }; try { return window.tpGM.gmModel({ kind: "ps", key: "ps:2026-12-27", wid: "2026-12-27", psi: 1 }).rows.map((r) => r.label); } finally { s.bracket = o; } });
    check("the postseason card counts playoff games as final, not in (in means pickers)", L.includes("Playoff bracket · 4 of 11 final"), JSON.stringify(L)); }
  check("the Computer's picks show after the lock", await m.evaluate(() => { const b = window.tpRecap.state.bowls.bot; return !!b && Object.keys(b.sel).length > 0 && Object.keys(b.sel).length <= 10; }));
  await pg.query(`update kv set value = value || '{"off":true}'::jsonb where key = 'bowls'`);
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(100);
  await c.reload(); await c.waitForSelector("#app:not([hidden])");
  check("the Bowls tab hides when the contest is off", await m.isHidden("#bowlsTab"));
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(100);

  // ---- Army-Navy, the real contest (item 31, Dec 6) ----
  await pg.query("delete from kv where key = 'armynavy'");
  const anAdm = (body) => c.evaluate((b) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json().then((j) => ({ s: r.status, j }))), body);
  await anAdm({ action: "armynavy", lock: new Date(Date.now() + 3 * 864e5).toISOString() });
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  check("pickers see the Army-Navy tab, with a red dot until their entry is in", !(await m.isHidden("#anTab")) && ((await m.getAttribute("#anTab", "class")) || "").includes("hot"));
  check("Picks points to Army-Navy while it is open", /Army-Navy: predict the halftime and final score/.test(await m.textContent("#v-picks")));
  await c.reload(); await c.waitForSelector("#app:not([hidden])");
  await c.evaluate(() => (location.hash = "#armynavy")); await c.waitForSelector("#an-fa");
  const anTop = await c.evaluate(() => { const v = document.querySelector("#v-armynavy"); const ps = [...v.querySelectorAll(".anplate p, .anplate h2")].map((x) => x.textContent.trim()); const ids = [...v.querySelectorAll(".anform .anbox")].map((x) => x.id); return { ps, ids, salute: !!v.querySelector(".ansalute"), trad: v.querySelectorAll(".antrad > div").length, txt: v.textContent }; });
  check("Army-Navy header: helmet, Army-Navy, anchor, then date, time, and place, then straight up, then the dated lock", /^\u{1FA96} Army-Navy \u2693$/u.test(anTop.ps[1]) && anTop.ps[2].startsWith("Sat, Dec 12") && anTop.ps[2].endsWith("East Rutherford, New Jersey") && anTop.ps[3].startsWith("Straight up") && /^Lock: \w{3}, \w{3} \d+, /.test(anTop.ps[4]), JSON.stringify(anTop.ps));
  check("Army-Navy has no prototype wording", !/Prototype|counts for nothing|Only you can see/i.test(anTop.txt));
  check("Army-Navy asks halftime first, then final, Army before Navy", anTop.ids.join() === "an-ha,an-hn,an-fa,an-fn", anTop.ids.join());
  check("Army-Navy has Salute to Service and traditions", anTop.salute && anTop.trad === 6);
  await c.fill("#an-fa", "17"); await c.fill("#an-fn", "17"); await c.fill("#an-ha", "7"); await c.fill("#an-hn", "3");
  check("a tied final is refused", (await c.textContent("#anErr")).includes("no ties"));
  await c.fill("#an-fn", "20"); await c.fill("#an-hn", "24");
  check("a halftime above the final is refused", (await c.textContent("#anErr")).includes("halftime"));
  await c.fill("#an-hn", "10"); await c.waitForTimeout(1000);
  check("a full entry reads back, saves, and clears the dot", (await c.textContent("#anRead")).includes("Navy wins by 3") && /Saved/.test(await c.textContent("#anSaved")) && !((await c.getAttribute("#anTab", "class")) || "").includes("hot"));
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#armynavy")); await c.waitForSelector("#an-fa");
  check("the Army-Navy entry comes back from the server after a reload", (await c.inputValue("#an-fn")) === "20");
  const anBad = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ armynavy: { ha: 7, hn: 7, fa: 14, fn: 14 } }) }).then((r) => r.status));
  check("the server refuses a tied final", anBad === 400, String(anBad));
  await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ armynavy: { ha: 10, hn: 3, fa: 24, fn: 13 } }) }));
  const anEarly = await anAdm({ action: "armynavy", final: [17, 20] });
  check("scores wait for the lock", anEarly.s === 409, JSON.stringify(anEarly));
  const anLn = await anAdm({ action: "armynavy", line: -3.5, total: 41.5 });
  check("the commissioner sets the line and total before the lock", anLn.s === 200, JSON.stringify(anLn));
  await anAdm({ action: "armynavy", lock: new Date(Date.now() - 60e3).toISOString() });
  const anLate = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ armynavy: { ha: 10, hn: 3, fa: 24, fn: 14 } }) }).then((r) => r.status));
  check("the server refuses an Army-Navy save after the lock", anLate === 423, String(anLate));
  await anAdm({ action: "armynavy", half: [7, 10] }); await anAdm({ action: "armynavy", final: [17, 20] });
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#armynavy")); await c.waitForSelector("#v-armynavy .bwt");
  const anRows = await c.evaluate(() => [...document.querySelectorAll("#v-armynavy .bwt tbody tr")].map((tr) => [...tr.children].map((td) => td.textContent.trim())));
  const anCh = await c.evaluate(() => window.tpRecap.state.armynavy.champs);
  check("final standings: the right winner first, the Computer unranked, and the champion saved", anRows.length >= 3 && anRows[0][0] === "1" && anRows.some((r) => r[1].includes("The Computer") && r[0] === "") && (await c.isDisabled("#an-fa")) && Object.values(anCh)[0].length === 1, JSON.stringify([anRows, anCh]));
  check("the Army-Navy win shows on the champion's career tile list", await c.evaluate(() => { const D = window.tpRecap.realStats(); return D.armynavy(2026).length === 1; }));
  {
    const G = await c.evaluate(() => { const T = window.tpRecap, G = window.tpGM; const Q = T.gmQueue().filter((x) => /^an/.test(x.kind)).map((x) => x.kind + (x.ready ? "+" : x.stale ? "-" : "")); const M = G.gmModel({ kind: "anf", key: "anf:2026" }); const M0 = G.gmModel({ kind: "an", key: "an:2026" }); const cv = document.createElement("canvas"); return { Q, title: M.title, h: Math.max(G.gmDraw(cv.getContext("2d"), M, 0), G.gmDraw(cv.getContext("2d"), M0, 0)), max: G.GM_MAXH }; });
    check("GroupMe: the Army-Navy final card is ready once the final is in, and the cards fit an iPhone screen", G.Q.includes("anf+") && G.Q.includes("anr-") && !G.Q.some((k) => /^an[+-]?$/.test(k)) && /wins Army-Navy|co-winners/.test(G.title) && G.h <= G.max, JSON.stringify(G));
  }
  check("the Army-Navy tab adds no sideways scroll on a phone", (await c.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await pg.query(`update kv set value = value || '{"off":true}'::jsonb where key = 'armynavy'`);
  {
    // Award Watch (item 65): open to every login, picks saved on the server, the server clock enforces the lock.
    const adm = (b) => c.evaluate((x) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(x) }).then(async (r) => ({ status: r.status, ...(await r.json()) })), b);
    const st = (pg) => pg.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => s.awards));
    const save = (pg, a) => pg.evaluate((x) => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ awards: x }) }).then((r) => r.status), a);
    const re = async (pg) => { await pg.evaluate(() => window.tpRecap.refresh(true)); await pg.waitForTimeout(150); };
    check("the lock can be moved by the commissioner", (await adm({ action: "award", lock: new Date(Date.now() + 7 * 864e5).toISOString() })).ok === true);
    check("a winner cannot go in before the lock", (await adm({ action: "award", k: "heis", winner: "Devon Dampier" })).status === 409);
    await re(m); await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(150);
    check("pickers see the Awards tab and a banner at the top of Picks while it is open", !(await m.isHidden("#awTab")) && (await m.evaluate(() => { const b = document.querySelector("#v-picks").firstElementChild; return !!b && b.matches("a.awban[href='#awards']") && /pick 6 award winners/.test(b.textContent); })) && (await m.evaluate(() => document.querySelector("#awTab").classList.contains("hot"))));
    await m.evaluate(() => (location.hash = "#awards")); await m.waitForSelector("#v-awards .awcard");
    check("Awards shows six award cards and ten contenders each (eleven for the Bednarik, Leonard Moore added Dec 10), with no prototype banner", (await m.locator("#v-awards .awcard:not(.awtb)").count()) === 6 && (await m.locator("#v-awards .awc").count()) === 61 && !/Prototype/.test(await m.textContent("#v-awards")));
    { const T = await m.evaluate(() => ({ tv: [...document.querySelectorAll("#v-awards .awtvc")].map((x) => x.textContent.replace(/\s+/g, " ").trim()), run: document.querySelector("#v-awards .awrun").textContent, carpet: document.querySelector("#v-awards .awcarpet").textContent, all: document.querySelector("#v-awards").textContent }));
      check("How to watch shows the awards show Fri Dec 11, 6 to 8 PM CT on ESPN and the Heisman Sat Dec 12, 6 PM CT on ABC", T.tv.length === 2 && /ESPN.*Home Depot.*Fri, Dec 11.*6 to 8 PM CT/.test(T.tv[0]) && /ABC.*Heisman.*Sat, Dec 12.*6 PM CT/.test(T.tv[1]) && /Fri Dec 11 · ESPN/.test(T.run) && /Sat Dec 12 · ABC/.test(T.run) && /Fri Dec 11, 6 PM CT on ESPN/.test(T.carpet) && !/Dec 10/.test(T.all.replace(/Program notes[\s\S]*$/, "")), JSON.stringify([T.tv, T.run, T.carpet, (T.all.replace(/Program notes[\s\S]*$/, "").match(/.{30}Dec 10.{30}/) || [])[0]])); }
    if (process.env.SHOT) { await m.locator("#v-awards").screenshot({ path: process.env.SHOT + "/aw-open.png" }); await m.evaluate(() => document.documentElement.setAttribute("data-theme", "dark")); await m.locator("#v-awards").screenshot({ path: process.env.SHOT + "/aw-open-dark.png" }); await m.evaluate(() => document.documentElement.removeAttribute("data-theme")); }
    await m.click('#v-awards [data-aw="heis"][data-awi="2"]'); await m.waitForTimeout(250); await m.click('#v-awards [data-aw="wr"][data-awi="0"]'); await m.waitForTimeout(250);
    const mine = (await st(m)).mine;
    check("award picks save on the server by name", mine.heis === "Devon Dampier" && mine.wr === "Jeremiah Smith" && Object.keys(mine).length === 2, JSON.stringify(mine));
    check("a name not on the list is refused", (await save(m, { heis: "Nobody Real" })) === 400);
    check("the tiebreaker card shows with a guess box before the lock", (await m.locator("#v-awards .awtb #awTbIn").count()) === 1);
    await m.fill("#awTbIn", "2400"); await m.dispatchEvent("#awTbIn", "change"); await m.waitForTimeout(300);
    const mtb = (await st(m)).mine;
    check("the Heisman points tiebreaker saves with the sheet", mtb.tb === 2400 && mtb.heis === "Devon Dampier" && mtb.wr === "Jeremiah Smith", JSON.stringify(mtb));
    check("a tiebreaker that is not a whole number from 0 to 3,000 is refused", (await save(m, { ...mtb, tb: -5 })) === 400 && (await save(m, { ...mtb, tb: 12.5 })) === 400 && (await save(m, { ...mtb, tb: 3001 })) === 400);
    check("the tiebreaker answer cannot go in before the lock", (await adm({ action: "award", tb: 2300 })).status === 409);
    check("values stay hidden before the lock", (await m.locator("#v-awards .awv").count()) === 0);
    await c.evaluate(() => (location.hash = "#awards")); await re(c); await c.waitForSelector("#v-awards .awcard");
    await c.click('#v-awards [data-aw="heis"][data-awi="2"]'); await c.waitForTimeout(250); await c.click('#v-awards [data-aw="qb"][data-awi="0"]'); await c.waitForTimeout(250);
    const ms = await st(m);
    check("before the lock a picker gets the count but nobody else's picks", ms.n === 2 && ms.picks === undefined && ms.entered === undefined, JSON.stringify(ms));
    await re(c);
    check("the Friday reminder mentions Award Watch while it is open", (await c.evaluate(() => window.tpGM.gmSoon().map((x) => x.label).join())) === "Award Watch");
    check("the commissioner sees who is in, with counts, never names picked", /Commish: who is in/.test(await c.textContent("#v-awards")) && Object.values((await st(c)).entered).sort().join() === "2,2" && (await st(c)).tbIn.length === 1 && /\(2, TB\)/.test(await c.textContent("#v-awards .awadm")));
    await c.evaluate(() => (location.hash = "#groupme")); await c.waitForSelector("#gmCard");
    const gq = await c.evaluate(() => { const q = window.tpRecap.gmQueue(), aw = q.find((x) => x.kind === "aw"); const sorted = q.every((x, i) => i === 0 || q[i - 1].slot <= x.slot); window.tpRecap.state.gmSel = "aw:2026"; window.tpRecap.renderGM(); return { ready: !!aw && aw.ready, sorted, slot: aw && new Date(aw.slot).toISOString() }; });
    await c.waitForTimeout(100);
    check("GroupMe lists the Award Watch opener, ready now, in date order with the rest", gq.ready && gq.sorted, JSON.stringify(gq));
    check("the Award Watch card names the contest and the lock", /AWARD WATCH/.test(await c.getAttribute("#gmCard", "alt")) && /Lock:/.test(await c.getAttribute("#gmCard", "alt")));
    const awPost = await adm({ action: "gmPosted", key: "aw:2026" }); await adm({ action: "gmPosted", key: "aw:2026", undo: true });
    check("the Award Watch post can be marked Posted", awPost.status === 200);
    const gq2 = await c.evaluate(() => window.tpRecap.gmQueue().filter((x) => /^aw[rl]?$/.test(x.kind)).map((x) => x.kind + ":" + (x.ready ? "r" : x.stale ? "s" : "l")).join());
    check("the Monday last call waits for lock day and the locked card waits for the lock", gq2 === "aw:r,awr:l,awl:l", gq2);
    await adm({ action: "award", lock: new Date(Date.now() + 2 * 3600e3).toISOString() }); await re(c);
    const gq3 = await c.evaluate(() => window.tpRecap.gmQueue().filter((x) => /^aw[rl]?$/.test(x.kind)).map((x) => x.kind + ":" + (x.ready ? "r" : x.stale ? "s" : "l")).join());
    check("on lock day the last call is ready", gq3 === "aw:r,awr:r,awl:l", gq3);
    await c.evaluate(() => { window.tpRecap.state.gmSel = "awr:2026"; window.tpRecap.renderGM(); }); await c.waitForTimeout(100);
    check("the last call card counts who is still out", /LAST CALL/.test(await c.getAttribute("#gmCard", "alt")) && /2 of \d+ pickers/.test(await c.getAttribute("#gmCard", "alt")));
    check("the last call and locked posts can be marked", (await adm({ action: "gmPosted", key: "awr:2026", undo: true })).status === 200 && (await adm({ action: "gmPosted", key: "awl:2026", undo: true })).status === 200);
    if (process.env.SHOT) { await c.waitForTimeout(600); await c.screenshot({ path: process.env.SHOT + "/aw-gm.png", fullPage: true }); }
    // Lock it.
    await adm({ action: "award", lock: new Date(Date.now() - 60000).toISOString() });
    await re(c); check("after its lock Award Watch drops off the Friday reminder", (await c.evaluate(() => window.tpGM.gmSoon().length)) === 0);
    check("a save after the lock is refused (423)", (await save(m, { heis: "CJ Carr" })) === 423);
    await re(m); await m.evaluate(() => window.tpRecap.render());
    const vals = await m.evaluate(() => [...document.querySelectorAll('#v-awards [data-aw="heis"] .awv')].map((x) => x.textContent));
    check("after the lock each candidate shows its split and its worth", vals[2] === "2 of 2 · worth 1" && vals[0] === "0 of 2 · nobody", JSON.stringify(vals));
    { const F = await m.evaluate(() => { const q = (s) => document.querySelector(s); const b = (k, i) => q(`#v-awards [data-aw="${k}"][data-awi="${i}"]`);
        return { carr: b("heis", 3).className, carrTag: b("heis", 3).textContent, smith: b("heis", 0).textContent, val3: b("heis", 3).querySelector(".awv").textContent,
          heisHead: [...document.querySelectorAll("#v-awards .awnom")][0].textContent, coachHead: [...document.querySelectorAll("#v-awards .awnom")][5].textContent,
          coachOut: document.querySelectorAll('#v-awards [data-aw="coach"].out').length, outs: document.querySelectorAll("#v-awards .awc.out").length,
          head: (q("#v-awards .awrh") || {}).textContent, ths: [...document.querySelectorAll("#v-awards .bwt th")].map((x) => x.textContent).join(),
          rows: [...document.querySelectorAll("#v-awards .bwt tbody tr")].map((r) => [...r.cells].map((c) => c.textContent).join("|")), ticket: q("#v-awards .awcount").textContent }; });
      check("after the lock a name cut from the finalists is grayed out with a Not a finalist tag; finalists get a chip", /\bout\b/.test(F.carr) && /Not a finalist/.test(F.carrTag) && /Finalist/.test(F.smith) && !/Not a finalist/.test(F.smith) && /· out$/.test(F.val3) && /The finalists · 4 of 10 still alive/.test(F.heisHead), JSON.stringify(F));
      check("Coach of the Year names no finalists, so no coach is out", F.coachOut === 0 && /no finalists named/.test(F.coachHead) && F.outs === 6 + 7 + 7 + 7 + 8, JSON.stringify([F.coachHead, F.outs]));
      check("before any winner the standings show Who's still alive with Alive and Max, the Computer unranked with its dead Doak Walker pick", /Who's still alive/.test(F.head) && F.ths === "#,Picker,Alive,Max,TB" && F.rows.length === 3 && F.rows.every((r) => /\|2of 6\|2\|/.test(r) || /Computer/.test(r)) && /^—\|🤖 The Computerall top picks\|5of 6\|2\|—$/.test(F.rows[2]), JSON.stringify(F.rows));
      if (process.env.SHOT) await m.locator("#v-awards").screenshot({ path: process.env.SHOT + "/aw-alive.png" });
      check("the ticket tells you how many of your picks are still alive and your best case", /Your picks: 2 of 6 still alive\. Best case 2 pts\./.test(F.ticket), F.ticket); }
    { const D = await m.evaluate(() => { const S = window.tpRecap.state, A = S.awards; A.mine = { ...A.mine, rb: "Jahiem White" }; if (A.picks && A.picks[S.uid]) A.picks[S.uid] = { ...A.picks[S.uid], rb: "Jahiem White" }; window.tpRecap.render();
        const b = document.querySelector('#v-awards [data-aw="rb"][data-awi="0"]'); return { cls: b.className, you: [...document.querySelectorAll("#v-awards .awyou")].map((x) => x.className + ":" + x.textContent).find((t) => /Jahiem/.test(t)) || "", ticket: document.querySelector("#v-awards .awcount").textContent }; });
      if (process.env.SHOT) { await m.evaluate(() => document.documentElement.setAttribute("data-theme", "dark")); await m.locator("#v-awards").screenshot({ path: process.env.SHOT + "/aw-dead.png" }); await m.evaluate(() => document.documentElement.removeAttribute("data-theme")); }
      check("your pick on a cut name shows gray and struck through with Your pick is out, and it counts as dead", /\bon\b/.test(D.cls) && /\bout\b/.test(D.cls) && /dead:Your pick is out: Jahiem White is not a finalist/.test(D.you) && /Your picks: 2 of 6 still alive/.test(D.ticket), JSON.stringify(D)); }
    await re(m);
    await m.evaluate(() => { location.hash = "#picks"; }); await m.waitForTimeout(150);
    check("at the lock the tab dot and the Picks banner both go", !(await m.evaluate(() => document.querySelector("#awTab").classList.contains("hot"))) && (await m.locator("#v-picks .awban").count()) === 0);
    await m.evaluate(() => (location.hash = "#awards")); await m.waitForTimeout(150);
    await re(c);
    const gq4 = await c.evaluate(() => { const q = window.tpRecap.gmQueue().filter((x) => /^aw[rl]?$/.test(x.kind)); window.tpRecap.state.gmSel = "awl:2026"; window.tpRecap.renderGM(); return q.map((x) => x.kind + ":" + (x.ready ? "r" : x.stale ? "s" : "l")).join(); });
    check("after the lock the locked card is ready and the others are done", gq4 === "aw:s,awr:s,awl:r", gq4);
    await c.evaluate(() => (location.hash = "#groupme")); await c.waitForTimeout(150); await c.evaluate(() => { window.tpRecap.state.gmSel = "awl:2026"; window.tpRecap.renderGM(); }); await c.waitForTimeout(100);
    const awlAlt = await c.getAttribute("#gmCard", "alt");
    check("the locked card shows the most picked name for each award", /PICKS ARE LOCKED/.test(awlAlt) && /Heisman: Devon Dampier \(2 of 2\)/.test(awlAlt), awlAlt);
    if (process.env.SHOT) { await c.waitForTimeout(600); await c.screenshot({ path: process.env.SHOT + "/awl-gm.png", fullPage: true }); }
    await c.evaluate(() => (location.hash = "#awards")); await re(c); await c.waitForSelector("#v-awards [data-awset]");
    await c.selectOption('#v-awards [data-awset="wr"]', "Jeremiah Smith"); await c.waitForTimeout(400);
    check("the commissioner enters a winner", (await st(c)).res.wr === "Jeremiah Smith");
    await re(m); await m.evaluate(() => window.tpRecap.render());
    const tbl = await m.textContent("#v-awards .bwt");
    check("standings show with the Computer unranked", /Standings so far/.test(await m.textContent("#v-awards")) && /The Computerall top picks/.test(tbl) && (await m.locator("#v-awards .bwt tr", { hasText: "The Computer" }).locator("td").first().textContent()) === "—");
    check("a lone right pick pays the whole room", /You got it: \+1/.test(await m.textContent("#v-awards")));
    { await re(c); const G = await c.evaluate(() => { const T = window.tpRecap, G = window.tpGM; const q = T.gmQueue(); const k = (n) => { const x = q.find((y) => y.kind === n); return x ? (x.ready ? "r" : x.stale ? "s" : "l") : "-"; }; const M = G.gmModel({ kind: "awa", key: "awa:2026" }); const ct = (n) => { const x = q.find((y) => y.kind === n); return x ? new Date(x.slot).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null; }; const cv = document.createElement("canvas"); return { awaAt: ct("awa"), awfAt: ct("awf"), rowsTxt: M.rows.map((r) => r.text).join(" | "), awa: k("awa"), awf: k("awf"), title: M.title, rows: M.rows.map((r) => r.label), h: Math.ceil(G.gmDraw(cv.getContext("2d"), M, 0)), max: G.GM_MAXH, sorted: q.every((x, i) => i === 0 || q[i - 1].slot <= x.slot) }; });
      check("GroupMe posts Awards night Fri Dec 11 8:30 PM CT, after the ESPN show, and Final winners Sat Dec 12 8:30 PM CT, after the Heisman", G.awaAt === "Fri, Dec 11, 8:30 PM" && G.awfAt === "Sat, Dec 12, 8:30 PM" && /Sat Dec 12, 6 PM CT on ABC/.test(G.rowsTxt), JSON.stringify([G.awaAt, G.awfAt, G.rowsTxt]));
      check("after the first award winner, the Awards night card is ready and the final waits for all six", G.awa === "r" && G.awf === "l" && G.sorted, JSON.stringify(G));
      check("the Awards night card lists the winners and fits an iPhone screen", G.title === "The envelopes are open" && G.rows[0] === "Winners" && G.h <= G.max, JSON.stringify(G));
      check("the Awards night card counts the pickers who took each winner", /Biletnikoff Award: Jeremiah Smith \(1 of \d+\)/.test(G.rowsTxt), G.rowsTxt); }
    check("before the Heisman points are in, the tiebreaker waits", /tiebreaker counts once the Heisman points are in/.test(await m.textContent("#v-awards")));
    check("the commissioner enters the Heisman points after the lock", (await adm({ action: "award", tb: 2300 })).ok === true && (await adm({ action: "award", tb: 1.5 })).status === 400);
    await re(m); await m.evaluate(() => window.tpRecap.render());
    check("standings show the guess and the miss", /2,400100 off/.test(await m.textContent("#v-awards .bwt")) && /Actual: 2,300 \(100 off\)/.test(await m.textContent("#v-awards .awtb")), await m.textContent("#v-awards .bwt"));
    const rk = await m.evaluate(() => window.tpRecap.awRank([{ id: "a", pts: 4, hits: 1, miss: 50 }, { id: "b", pts: 4, hits: 1, miss: 10 }, { id: "c", pts: 4, hits: 2, miss: 10 }, { id: "d", pts: 6, hits: 1, miss: 900 }]).map((x) => x.id + x.rk).join());
    check("ranking: points, then the smaller tiebreaker miss, exact ties share", rk === "d1,c2,b2,a4", rk);
    check("no Award Watch champion until all six winners are in", !((await st(m)).champs || {})[2026]);
    {
      const L = (await st(c)).list, pick = { heis: "Devon Dampier", qb: "Darian Mensah", wr: "Jeremiah Smith" };
      for (const a of L) await adm({ action: "award", k: a.k, winner: pick[a.k] || a.c[a.c.length - 1][0] });
      const fin = await st(m), muid = await m.evaluate(() => window.tpRecap.state.uid);
      check("all six in: the Heisman points break the tie and the champion is saved", JSON.stringify(fin.champs[2026]) === JSON.stringify([muid]), JSON.stringify(fin.champs));
      { await re(c); const G = await c.evaluate(() => { const T = window.tpRecap, G = window.tpGM; const x = T.gmQueue().find((y) => y.kind === "awf"); const M = G.gmModel({ kind: "awf", key: "awf:2026" }); const cv = document.createElement("canvas"); return { ready: !!x && x.ready, title: M.title, rows: M.rows.map((r) => r.label), h: Math.ceil(G.gmDraw(cv.getContext("2d"), M, 0)), max: G.GM_MAXH }; });
        check("with all six winners in, the Final winners card is ready, crowns the winner, and fits an iPhone screen", G.ready && / wins Award Watch!$/.test(G.title) && G.rows.includes("Heisman Trophy") && G.h <= G.max, JSON.stringify(G));
        check("the Award Watch final post can be marked Posted", (await adm({ action: "gmPosted", key: "awf:2026" })).status === 200 && (await adm({ action: "gmPosted", key: "awf:2026", undo: true })).status === 200); }
      await re(m);
      const car = await m.evaluate((u) => { const d = document.createElement("div"); d.innerHTML = window.tpStats.careerPanel(window.tpStats.realStats(), u); return d.textContent; }, muid);
      check("the Award Watch win shows in Career wins", /Award Watch wins1/.test(car), car);
      await adm({ action: "award", k: "coach", winner: null });
      check("clearing a winner clears the champion", !((await st(m)).champs || {})[2026]);
    }
    const awOv = await m.evaluate(() => [...document.querySelectorAll("#v-awards *")].filter((e) => e.getBoundingClientRect().right > document.documentElement.clientWidth + 1).slice(0, 4).map((e) => e.tagName + "." + e.className + ":" + Math.round(e.getBoundingClientRect().right)).join());
    check("the Awards tab adds no sideways scroll on a phone", (await m.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0, awOv);
    if (process.env.SHOT) { await m.screenshot({ path: process.env.SHOT + "/aw-lock.png", fullPage: true }); await m.locator("#v-awards").screenshot({ path: process.env.SHOT + "/aw-lock-el.png" }); }
    await c.evaluate(() => { window.tpRecap.state.gmSel = null; });
  }
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(100);

  {
    const sv = await m.evaluate(() => { const T = window.tpRecap, p = T.state.uid; return { one: T.survTag(p, { [p]: [1] }), two: T.survTag(p, { [p]: [1, 2] }), none: T.survTag(p, {}), bot: T.survTag("robo", {}) }; });
    check("a Survivor run winner gets a skull mark, and a skull times N for more runs", /\u{1F480}<\/span>/u.test(sv.one) && /Run 1"/.test(sv.one) && /\u{1F480}×2/u.test(sv.two) && /Run 1 and Run 2/.test(sv.two) && sv.none === "" && sv.bot === "", JSON.stringify(sv));
  }
  // ---- GroupMe tab ----
  {
    const rk = await c.evaluate(() => window.tpRecap.gmGameRows([{ slot: 1, away: "Alabama", home: "LSU", awayRank: 99, homeRank: 7, homeLine: -3.5 }, { slot: 2, away: "Utah", home: "Ohio State", awayRank: 0, homeRank: 25, homeLine: 7.5 }]));
    check("GroupMe slate shows no rank for an unranked team", rk[0].ar === "" && rk[0].hr === 7 && rk[1].ar === "" && rk[1].hr === 25, JSON.stringify(rk));
  }
  check("pickers do not see the GroupMe tab", await m.isHidden("#gmTab"));
  await m.evaluate(() => (location.hash = "#groupme")); await m.waitForTimeout(150);
  check("a picker sent to GroupMe lands on Picks", await m.evaluate(() => location.hash !== "#groupme" || document.querySelector("#v-groupme").hidden || !document.querySelector("#gmCard")));
  const gmBad = await m.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "gmPosted", key: "live:2026-w11" }) }).then((r) => r.status));
  check("a picker cannot mark a GroupMe post", gmBad === 403, String(gmBad));
  await m.evaluate(() => (location.hash = "#picks"));
  await c.evaluate(() => (location.hash = "#groupme")); await c.waitForSelector("#gmCard[src]");
  const gm1 = await c.evaluate(() => ({ title: document.querySelector("#gmCard").alt.split("\n")[1] || "", w: document.querySelector("#gmCard").naturalWidth, rows: document.querySelectorAll("#v-groupme .gmq li").length, cur: (document.querySelector('#v-groupme .gmq [aria-current="true"]') || {}).textContent || "", tiles: document.querySelectorAll("#goFoot .gotile").length }));
  check("GroupMe draws the card as a 1179 px image (iPhone width), the week's posts, and no tiles", gm1.title.length > 0 && gm1.w === 1179 && gm1.rows >= 1 && gm1.tiles === 0, JSON.stringify(gm1));
  const gmDl = c.waitForEvent("download", { timeout: 5000 }).catch(() => null);
  check("GroupMe shows the best time to post the card and the timing notes", /Post it: \w{3}, \w{3} \d+, \d+:\d\d [AP]M/.test(await c.textContent("#v-groupme")) && /Posting times\./.test(await c.textContent("#v-groupme")));
  { const dots = await c.evaluate(() => ({ bw: document.querySelector("#bowlsTab").classList.contains("hot"), an: document.querySelector("#anTab").classList.contains("hot"),
      tue: window.tpRecap.gmDue(Date.parse("2026-11-10T18:00:00Z")), thu: window.tpRecap.gmDue(Date.parse("2026-11-12T18:00:00Z")),
      days: [0, 1, 2, 3, 4, 5, 6].map((i) => window.tpRecap.gmDue(Date.parse("2026-11-15T18:00:00Z") + i * 864e5)) }));
    check("the closed Bowls and Army-Navy contests show no action dot", !dots.bw && !dots.an, JSON.stringify(dots));
    check("GroupMe dot never shows on a day with no post (Tue, Thu, Mon, Fri)", !dots.tue && !dots.thu && !dots.days[1] && !dots.days[2] && !dots.days[4] && !dots.days[5], JSON.stringify(dots)); }
  { const ic = await c.evaluate(async () => { const hrefs = [...document.querySelectorAll('link[rel="icon"],link[rel="apple-touch-icon"]')].map((l) => l.getAttribute("href")); const ok = await Promise.all(hrefs.map((h) => fetch(h).then((r) => r.ok))); return { hrefs, ok }; });
    check("site icons are linked and load (tab, bookmark, iPhone home screen)", ic.hrefs.length === 3 && ic.ok.every(Boolean), JSON.stringify(ic)); }
  check("GroupMe has Copy URL in place of Copy text", (await c.textContent('#v-groupme [data-gm="copyurl"]')) === "Copy URL" && !(await c.$('#v-groupme [data-gm="copytxt"]')));
  await c.click('#v-groupme [data-gm="share"]');
  const gmFile = await gmDl;
  check("Save or share downloads the PNG where the share sheet is not offered", !!gmFile && /^tators-picks-[a-z0-9-]+\.png$/.test(gmFile.suggestedFilename()), gmFile ? gmFile.suggestedFilename() : "no download");
  const gmFit = [];
  for (const k of ["live", "last", "lock", "final", "pv"]) { await c.evaluate(() => document.querySelectorAll("#v-groupme details.gmdonef").forEach((d) => (d.open = true))); const sel = await c.$(`#v-groupme [data-gmsel^="${k}:"]`); if (!sel) continue; await sel.click();
    await c.waitForFunction(() => { const i = document.querySelector("#gmCard"); return i && i.src && !i.classList.contains("wait") && i.complete && i.naturalWidth; }, null, { timeout: 5000 }).catch(() => {});
    gmFit.push([k, await c.evaluate(() => { const i = document.querySelector("#gmCard"); return +(i.naturalHeight / i.naturalWidth).toFixed(3); })]); }
  const gmWorst = await c.evaluate(() => { const { gmDraw, GM_W, GM_MAXH } = window.tpGM; const cv = document.createElement("canvas");
    const games = Array.from({ length: 10 }, (_, i) => ({ away: "Mississippi State", ar: 21 + i % 4, ac: "#660000", home: "North Carolina State", hr: 12, hc: "#cc0000", at: "at", line: "NCST −10.5" }));
    const rows = [["🎯", "Tiebreaker", "Total points in Mississippi State at North Carolina State."], ["💀", "Survivor", "Last week of this run. 12 still alive. Survive and you share it."], ["👀", "Leader watch", "Christopher B leads with 23 pts. Jonathan W is 2 back.", 1]].map(([ic, label, text, fun]) => ({ ic, label, text, fun: !!fun }));
    const h = gmDraw(cv.getContext("2d"), { league: "Tator's Picks", kick: "Week 11", title: "Picks are live", sub: "Lock: Sat 10:15 AM CT", rows, games, foot: "Lines are final. Get your picks in." }, 0);
    return { h: Math.ceil(h), max: GM_MAXH, w: GM_W }; });
  check("a full 10 game Picks live card still fits an iPhone screen", gmWorst.h <= gmWorst.max, JSON.stringify(gmWorst));
  // ---- Friday reminder (Nov 19) ----
  const gmFri = await c.evaluate(() => { const { gmDraw, GM_MAXH } = window.tpGM; const cv = document.createElement("canvas");
    const games = Array.from({ length: 10 }, (_, i) => ({ away: "Mississippi State", ar: 21 + i % 4, ac: "#660000", home: "North Carolina State", hr: 12, hc: "#cc0000", at: "at", line: "NCST −10.5 · 11:30 AM" }));
    const rows = [["📝", "Sheets in", "9 of 14. Games are tomorrow. Take a look and make your picks.", "gold"], ["💀", "Survivor", "12 still alive. Don't forget your Survivor pick.", "purple"], ["🏆", "Award Watch", "Pick 6 award winners on the Awards tab. 11 in so far. Locks Mon 10:00 PM CT.", "blue"]].map(([ic, label, text, tone, fun]) => ({ ic, label, text, tone, fun: !!fun }));
    const h = gmDraw(cv.getContext("2d"), { league: "Tator's Picks", kick: "Week 12 · Games tomorrow", title: "Set your lineup", sub: "Lock: Sat 10:15 AM CT", rows, games, foot: "Make your picks in the app. Times are Central." }, 0);
    return { h: Math.ceil(h), max: GM_MAXH }; });
  check("a full Friday card with the slate and a contest still fits an iPhone screen", gmFri.h <= gmFri.max, JSON.stringify(gmFri));
  const fri = await c.evaluate(() => { const T = window.tpRecap, S = T.state, G = window.tpGM; const wid = T.curWeek().id, w = S.weeks[wid], keep = { status: w.status, deadline: w.deadline };
    const now = Date.now(); w.status = "open"; w.deadline = new Date(now + 20 * 3600e3).toISOString();
    const q1 = T.gmQueue().filter((x) => x.wid === wid).map((x) => x.kind + (x.ready ? "+" : "")).join();
    const M = G.gmModel({ kind: "fri", wid, wk: w.week, key: "fri:" + wid });
    w.deadline = new Date(now + 40 * 3600e3).toISOString(); const early = T.gmQueue().find((x) => x.key === "fri:" + wid).ready;
    w.status = keep.status; w.deadline = keep.deadline;
    return { q1, kick: M.kick, title: M.title, rows: M.rows.map((r) => r.label), line: (M.games[0] || {}).line, early }; });
  check("the Friday reminder sits between Picks live and Last call and is ready on lock eve", /live\+,fri\+,last\+/.test(fri.q1) && fri.early === false, JSON.stringify(fri));
  check("the Friday card says games are coming, counts sheets, and puts kickoff times on the slate", /^Week \d+ · Games /.test(fri.kick) && fri.rows[0] === "Sheets in" && / · \d{1,2}(:\d\d)? (AM|PM)$/.test(fri.line || ""), JSON.stringify(fri));
  // ---- Final card (Nov 15): colored rows, confetti, Survivor wording ----
  const gmFinal = await c.evaluate(() => { const { gmDraw, GM_MAXH } = window.tpGM; const cv = document.createElement("canvas");
    const rows = [["🏆", "Weekly winner", "Christopher Montgomery takes the belt with 10 points! 🥇", "gold"], ["GP", "Field goals", "9 of 16 split the uprights! 🙌", "green"],
      ["👑", "Survivor champion", "Christopher Montgomery outlasted everyone and wins Survivor outright! 💀🏆", "purple"], ["🔥", "Hot week", "Christopher Montgomery, Jonathan Williamson, Sarah Beth went 7+ against the spread! 🔥", "red"],
      ["📈", "Season leaders", "🥇 Christopher Montgomery, 40 pts\n🥈 Jonathan Williamson, 38 pts\n🥉 Sarah Beth, 37 pts", "blue"], ["👀", "Leader watch", "Christopher Montgomery leads with 40 pts. Jonathan Williamson is 2 back.", null, 1]]
      .map(([ic, label, text, tone, fun]) => ({ ic, label, text, tone, fun: !!fun }));
    const h = gmDraw(cv.getContext("2d"), { league: "Tator's Picks", kick: "Week 11 · Final", title: "That's a wrap!", sub: "📣 The recap is live in the app! 📣", rows, games: [], foot: "Full recap on the Recap tab! 👉", confetti: true }, 0);
    return { h: Math.ceil(h), max: GM_MAXH }; });
  check("a full Final card with every row still fits an iPhone screen", gmFinal.h <= gmFinal.max, JSON.stringify(gmFinal));
  const gmSurv = await c.evaluate(() => { const G = window.tpGM; const ids = G.gmIds(); const L = (n, last) => G.gmSurvLine(ids.slice(0, n), last).slice(1, 3).join(": ");
    return { one: L(1, true), two: ids.length > 1 ? L(2, true) : "skip", mid: L(1, false), none: L(0, true) }; });
  check("a lone survivor wins Survivor outright, never 'sharing'", !gmSurv || (/outright/.test(gmSurv.one) && !/shar/i.test(gmSurv.one)), JSON.stringify(gmSurv));
  check("two or more survivors share it as co-champions", !gmSurv || gmSurv.two === "skip" || (/co-champions/i.test(gmSurv.two) && /share/.test(gmSurv.two)), JSON.stringify(gmSurv));
  check("mid-run Survivor names the last one standing, and an empty run says nobody made it", /last one standing/.test(gmSurv.mid) && /Nobody/.test(gmSurv.none), JSON.stringify(gmSurv));
  check("every card fits an iPhone screen (9 by 19.5)", gmFit.length >= 4 && gmFit.every(([, r]) => r <= 19.5 / 9), JSON.stringify(gmFit));
  await c.evaluate(() => { const b = document.querySelector('#v-groupme .gmq [data-gmsel^="final:"]'); if (b) b.click(); });
  await c.waitForFunction(() => { const i = document.querySelector("#gmCard"); return i && i.src && !i.classList.contains("wait"); }, null, { timeout: 5000 }).catch(() => {});
  const gmTxt = await c.getAttribute("#gmCard", "alt");
  check("each card carries one fun fact row", /Leader watch|Computer watch|Lone wolf|League fact/.test(gmTxt), gmTxt.split("\n").filter((l) => / watch:| wolf:| fact:/.test(l)).join(" | "));
  check("the text version names the week, ends with the site link, and stays under 1,000 characters", /WEEK \d+/.test(gmTxt) && gmTxt.length <= 1000 && gmTxt.includes("🔗 http"), String(gmTxt.length));
  const gmKey = await c.getAttribute('#v-groupme [data-gm="post"]:not([disabled])', "data-key").catch(() => null);
  if (gmKey) {
    await c.click('#v-groupme [data-gm="post"]'); await c.waitForTimeout(400);
    const gmS = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
    check("Posted saves on the server and moves on", !!(gmS.groupme && gmS.groupme.posted[gmKey]) && (await c.getAttribute(`#v-groupme [data-gmsel="${gmKey}"]`, "aria-current")) !== "true", gmKey);
    check("the posted row says Posted", (await c.textContent(`#v-groupme [data-gmsel="${gmKey}"]`)).includes("Posted"));
    {
      // Item 66: the posted card shows once per device on a picker's next visit.
      const ms = await m.evaluate(() => fetch("/api/state").then((r) => r.json()));
      check("Posted saves the card image and lists it for pickers", (ms.gmCards || []).some((x) => x.key === gmKey) && !(ms.gmCards[0] || {}).png, JSON.stringify(ms.gmCards));
      const img = await m.evaluate((k) => fetch("/api/state?part=card&key=" + encodeURIComponent(k)).then((r) => r.headers.get("content-type")), gmKey);
      check("the card image comes back as a PNG", img === "image/png", img);
      const pop = async () => { await m.evaluate(() => window.tpRecap.refresh(true)); await m.waitForTimeout(150);
        return m.evaluate(() => { document.querySelectorAll("#reveal").forEach((x) => x.remove()); localStorage.removeItem("tp-gmcard-" + window.tpRecap.state.uid); window.tpRecap.revealCard(); return !!document.querySelector("#reveal.gmpop"); }); };
      await m.evaluate(() => window.tpRecap.refresh(true)); await m.waitForTimeout(200);
      const dbg = await m.evaluate((k) => { const T = window.tpRecap, S = T.state; const c = (S.gmCards || []).find((x) => x.key === k); return { c, n: (S.gmCards || []).length, rookie: !S.pickedIn.includes(S.uid), rm: (S.config.removed || []).includes(S.uid), cw: S.canWrite, exp: c && T.gcExpired(c), weeks: Object.keys(S.weeks).map((w) => w + ":" + S.weeks[w].status), owner: S.isOwner }; }, gmKey);
      check("a picker who has not seen it gets the card full screen", await pop(), JSON.stringify(dbg));
      await m.waitForFunction(() => { const i = document.querySelector("#reveal.gmpop .gpimg"); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 5000 }).catch(() => {});
      check("the pop-up shows the exact 1179 px image", (await m.evaluate(() => document.querySelector("#reveal.gmpop .gpimg").naturalWidth)) === 1179);
      if (process.env.SHOT) { await m.waitForTimeout(500); await m.screenshot({ path: process.env.SHOT + "/gc-pop.png" }); }
      await m.click("#reveal.gmpop .gpdone");
      check("Got it closes the card", (await m.locator("#reveal.gmpop").count()) === 0);
      await m.evaluate(() => window.tpRecap.revealCard());
      check("the same card never shows twice on a device", (await m.locator("#reveal.gmpop").count()) === 0);
      await m.waitForTimeout(300); await c.evaluate(() => window.tpRecap.refresh(true)); await c.waitForTimeout(200);
      await c.evaluate(() => { window.tpRecap.state.gmSel = null; window.tpRecap.renderGM(); });
      const sby = await c.evaluate((k) => window.tpRecap.gcSeenBy(k), gmKey);
      check("Commish sees who has seen it in the app", sby.n === 1 && sby.of >= 1 && /Seen in the app by 1 of/.test(await c.textContent(`#v-groupme [data-gmsel="${gmKey}"]`)), JSON.stringify(sby));
      const drop = await m.evaluate(() => { const T = window.tpRecap; localStorage.removeItem("tp-gmcard-" + T.state.uid); const d = document.createElement("div"); d.id = "reveal"; document.body.appendChild(d);
        T.revealCard(); const shown = !!document.querySelector("#reveal.gmpop"); d.remove(); T.revealCard(); return { shown, after: !!document.querySelector("#reveal.gmpop") }; });
      check("another pop-up wins and the card is dropped for good", !drop.shown && !drop.after, JSON.stringify(drop));
      await m.evaluate(() => document.querySelectorAll("#reveal").forEach((x) => x.remove()));
      check("the commissioner never gets the card", await c.evaluate(() => { localStorage.removeItem("tp-gmcard-" + window.tpRecap.state.uid); window.tpRecap.revealCard(); return !document.querySelector("#reveal.gmpop"); }));
      const ex = await m.evaluate(() => { const T = window.tpRecap, S = T.state, now = Date.now(), at = new Date(now - 3600e3).toISOString(), keep = S.weeks;
        S.weeks = { "2030-w01": { id: "2030-w01", status: "open", deadline: new Date(now + 864e5).toISOString() }, "2030-w02": { id: "2030-w02", status: "open", deadline: new Date(now - 60e3).toISOString() }, "2030-w03": { id: "2030-w03", status: "final", deadline: new Date(now - 864e5).toISOString() } };
        const r = { liveOpen: T.gcExpired({ kind: "live", wid: "2030-w01", at }), liveLocked: T.gcExpired({ kind: "live", wid: "2030-w02", at }), lockLive: T.gcExpired({ kind: "lock", wid: "2030-w02", at }), lockFinal: T.gcExpired({ kind: "lock", wid: "2030-w03", at }),
          finalNext: T.gcExpired({ kind: "final", wid: "2030-w00", at }), finalLast: T.gcExpired({ kind: "final", wid: "2030-w03", at }), old: T.gcExpired({ kind: "live", wid: "2030-w01", at: new Date(now - 9 * 864e5).toISOString() }), pvOpen: T.gcExpired({ kind: "pv", wid: "2030-w01", at }) };
        S.weeks = keep; return r; });
      check("cards expire on schedule (Picks live at the lock, Locked at final, Final when the next week opens, Preview at open, 8 days at most)", !ex.liveOpen && ex.liveLocked && !ex.lockLive && ex.lockFinal && ex.finalNext && !ex.finalLast && ex.old && ex.pvOpen, JSON.stringify(ex));
    }
    await c.click(`#v-groupme [data-gmsel="${gmKey}"]`); await c.click('#v-groupme [data-gm="undo"]'); await c.waitForTimeout(400);
    const gmU = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
    check("Undo posted clears the mark", !gmU.groupme.posted[gmKey]);
    check("Undo posted removes the card from the app", !((await m.evaluate(() => fetch("/api/state").then((r) => r.json()))).gmCards || []).some((x) => x.key === gmKey));
    await c.click(`#v-groupme [data-gmsel="${gmKey}"]`);
    check("GroupMe has one About this note", (await c.locator("#v-groupme details.info").count()) === 1);
    {
      // A draft week lists its other posts ahead as Later rows with best times; none can be opened or drawn (Nov 17).
      const ah = await c.evaluate(() => { const T = window.tpRecap, S = T.state, cw = S.config.currentWeek, wk = S.weeks[cw], keep = { st: wk.status, pv: S.preview };
        wk.status = "draft"; S.preview = { week: wk.week, games: wk.games };
        const Q = T.gmQueue(), nx = T.gmNext(); T.renderGM();
        const rows = [...document.querySelectorAll("#v-groupme .gmq li")].map((li) => (li.classList.contains("ahead") ? "A:" : "") + li.textContent);
        const out = { kinds: Q.map((x) => x.kind + (x.ahead ? "*" : "")).join(","), next: nx.kind, rows, open: document.querySelectorAll("#v-groupme .gmq li.ahead button").length, note: /draw once picks open/.test(document.querySelector("#v-groupme").textContent) };
        wk.status = keep.st; S.preview = keep.pv; T.renderGM(); return out; });
      check("a draft week lists Picks live, Set your lineup, Last call, Locked, and Final ahead with post times", ah.kinds.split(",").filter((k) => !/^aw/.test(k)).join(",") === "pv,live*,fri*,last*,lock*,final*" && /^(pv|aw[af])$/.test(ah.next) /* award cards lead once their real dates (Dec 11, 12) pass */ && ah.open === 0 && ah.note && ah.rows.filter((r) => r.startsWith("A:")).length === 5 && ah.rows.some((r) => /8:30 PM.*Picks live/.test(r)), JSON.stringify(ah));
    }
    { const sk = c.locator('#v-groupme [data-gm="skip"]'); await sk.scrollIntoViewIfNeeded(); await c.evaluate(() => window.scrollBy(0, -220)); await c.screenshot({ path: "dev/test-gmskip.png" }); }
    check("a gray Skipped button sits under Posted", await c.evaluate(() => { const p = document.querySelector('#v-groupme [data-gm="post"]'), s = document.querySelector('#v-groupme [data-gm="skip"]'); return !!p && !!s && s.textContent === "Skipped" && s.getBoundingClientRect().top > p.getBoundingClientRect().bottom - 1; }));
    await c.click('#v-groupme [data-gm="skip"]'); await c.waitForTimeout(400);
    const gmK = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
    check("Skipped saves on the server, moves on, and the row says Skipped", !!(gmK.groupme.posted[gmKey] && gmK.groupme.skipped && gmK.groupme.skipped[gmKey]) && (await c.textContent(`#v-groupme [data-gmsel="${gmKey}"]`)).includes("Skipped"));
    await c.click(`#v-groupme [data-gmsel="${gmKey}"]`); await c.click('#v-groupme [data-gm="undo"]'); await c.waitForTimeout(400);
    const gmK2 = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
    check("Undo skipped clears both marks", !gmK2.groupme.posted[gmKey] && !(gmK2.groupme.skipped || {})[gmKey]);
  } else check("GroupMe has a ready post to mark", false, gm1.cur);
  const gmFriKey = await c.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "gmPosted", key: "fri:2026-w99", undo: true }) }).then((r) => r.status));
  check("GroupMe accepts the Friday Set your lineup key", gmFriKey === 200, String(gmFriKey));
  const gmBadKey = await c.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "gmPosted", key: "x:<b>" }) }).then((r) => r.status));
  check("GroupMe refuses an unknown post key", gmBadKey === 400, String(gmBadKey));
  check("pickers never receive GroupMe marks", !(await m.evaluate(() => fetch("/api/state").then((r) => r.json()))).groupme);
  check("the GroupMe tab adds no sideways scroll on a phone", (await c.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 0);
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(100);

  // ---- engagement and the page visit switch ----
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  await m.evaluate(() => (location.hash = "#rules")); await m.waitForTimeout(150);
  await m.evaluate(() => window.tpEng.flush()); await m.waitForTimeout(300);
  const mPlain = await m.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("pickers never receive engagement data", !mPlain.engage);
  const poison = await m.evaluate(() => fetch("/api/state", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pages: { admin: 5, rules: 1 }, recaps: ["bad id"] }) }).then((r) => r.status));
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.waitForTimeout(300);
  const cSt = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
  const mid = mPlain.me.id;
  check("the commissioner sees last seen and tabs", cSt.engage && cSt.engage[mid] && !!cSt.engage[mid].last && cSt.engage[mid].pages.rules >= 2, JSON.stringify(cSt.engage));
  check("unknown tabs and bad week ids are dropped", poison === 200 && !cSt.engage[mid].pages.admin && !Object.keys(cSt.engage[mid].recaps).some((k) => k === "bad id"));
  await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(250);
  await c.evaluate(() => { document.querySelectorAll('#v-commish details[data-sec]').forEach((d) => (d.open = true)); });
  check("the Engagement section lists pickers", /Engagement/.test(await c.textContent("#v-commish")) && /Last seen/.test(await c.textContent("#v-commish")));
  {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const bd = (cSt.engage[mid].byDay || {})[today];
    check("engagement keeps daily counts by Central date", bd && bd.t >= 2 && bd.p && bd.p.rules >= 2 && !bd.p.admin, JSON.stringify(cSt.engage[mid].byDay));
    const sec = '#v-commish details[data-sec="engage"]';
    const head = await c.$$eval(sec + " table.engt thead th", (t) => t.map((x) => x.textContent));
    check("Engagement has Weeks in, Days, and Tabs columns", head.join("|").startsWith("Picker|Weeks in|Days|Tabs|Last seen"), head.join("|"));
    check("Engagement starts on 7 days, most active first", (await c.getAttribute(sec + ' [data-engwin="7"]', "aria-pressed")) === "true" && (await c.getAttribute(sec + ' [data-engsort="active"]', "aria-pressed")) === "true");
    await c.click(sec + ' [data-engwin="all"]'); await c.waitForTimeout(150);
    check("the window switch redraws in place and stays open", (await c.getAttribute(sec + ' [data-engwin="all"]', "aria-pressed")) === "true" && (await c.$eval(sec, (d) => d.open)) && /since Nov 3/.test(await c.textContent(sec)));
    await c.click(sec + ' [data-engsort="weeks"]'); await c.waitForTimeout(150);
    const wk = await c.$$eval(sec + " table.engt tbody tr", (rs) => rs.map((r) => r.children[1].textContent.trim()));
    const num = (t) => (/^(\d+) of/.exec(t) || [0, 0])[1] * 1;
    check("Weeks in sorts most weeks first, None last", wk.length > 1 && wk.every((t, i) => i === 0 || num(wk[i - 1]) >= num(t)) && (!wk.includes("None") || wk.slice(wk.indexOf("None")).every((t) => t === "None")), wk.join(","));
    await c.click(sec + ' [data-engwin="7"]'); await c.click(sec + ' [data-engsort="active"]');
  }
  const ob = cSt.engage[mid].onboard || {};
  check("the walk-on steps are recorded once each", ["welcome", "suit", "jersey", "rules", "sheet"].every((k) => ob[k]) && !ob.skip, JSON.stringify(ob));
  const fun = await c.textContent("#v-commish");
  check("Engagement shows the first login funnel", /First login/.test(fun) && /Welcome 1 · Let's go 1 · Jersey 1 · Rules 1 \(skipped 0\) · First sheet 1/.test(fun), fun.slice(fun.indexOf("First login"), fun.indexOf("First login") + 200));
  check("the page visit switch starts off", !(await c.isChecked("#liveChk")) && cSt.auto.live.on === false && cSt.auto.live.gap === 10 && cSt.auto.live.cap === 80);
  const badGap = await c.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "autoSettings", live: { gap: 1 } }) }).then((r) => r.status));
  check("a gap under 5 minutes is refused", badGap === 400);
  await c.check("#liveChk"); await c.waitForTimeout(400);
  const onSt = await c.evaluate(() => fetch("/api/state").then((r) => r.json()));
  check("the switch saves", onSt.auto.live.on === true && onSt.config.liveRun.on === true);
  await c.evaluate(() => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "autoSettings", live: { on: false } }) }));
  await m.reload(); await m.waitForSelector("#app:not([hidden])"); await m.waitForTimeout(300);
  await m.screenshot({ path: "dev/test-standings.png", fullPage: false });
  // CFP bracket prototype
  const cfp25 = "Miami,Georgia,Utah,Indiana,Alabama,Kentucky,Texas,UCLA,BYU,Ole Miss,Notre Dame,Ohio State,Tennessee,LSU,Texas Tech,Wake Forest,Houston,Missouri,Iowa,USC,South Carolina,Arizona,Oregon,Florida,Boise State".split(",").map((team, i) => ({ rank: i + 1, team, record: "7-1" }));
  const cfpConf = { Miami: "ACC", "Wake Forest": "ACC", Georgia: "SEC", Alabama: "SEC", Kentucky: "SEC", Texas: "SEC", "Ole Miss": "SEC", Tennessee: "SEC", LSU: "SEC", Missouri: "SEC", "South Carolina": "SEC", Florida: "SEC", Utah: "Big 12", BYU: "Big 12", "Texas Tech": "Big 12", Houston: "Big 12", Arizona: "Big 12", Indiana: "Big Ten", UCLA: "Big Ten", "Ohio State": "Big Ten", Iowa: "Big Ten", USC: "Big Ten", Oregon: "Big Ten", "Notre Dame": "Independent", "Boise State": "Pac-12" };
  const fld = await c.evaluate(([teams, conf]) => {
    const { cfpField } = window.tpBracket;
    const now = cfpField({ teams }, conf);
    const noNd = cfpField({ teams: teams.filter((t) => t.team !== "Notre Dame").map((t, i) => ({ ...t, rank: i + 1 })).concat([{ rank: 13.5, team: "Notre Dame" }]) }, conf);
    const noG6 = cfpField({ teams: teams.filter((t) => t.team !== "Boise State") }, conf);
    const noC = cfpField({ teams }, { ...conf, Miami: "" });
    const no25 = teams.filter((t) => t.team !== "Boise State");
    const conf2 = { ...conf, Liberty: "Conference USA" };
    const apG6 = { teams: [{ rank: 21, team: "Liberty" }, { rank: 23, team: "Boise State" }] };
    const pick = cfpField({ teams: no25 }, conf2, { g6: "Boise State", ap: apG6 });
    const byAp = cfpField({ teams: no25 }, conf2, { ap: apG6 });
    const notG6 = cfpField({ teams: no25 }, conf2, { g6: "USC", ap: apG6 });
    const spG6 = { teams: [{ rank: 30, team: "Boise State" }, { rank: 75, team: "Liberty" }] };
    const est = cfpField({ teams: no25 }, conf2, { ap: apG6, sp: spG6 });
    const loose = cfpField({ teams: no25 }, { ...conf2, "Boise State": "Pac 12 Conference", Liberty: "C-USA" }, { ap: apG6, sp: spG6 });
    const g6x = { est: est.seeds[11] && est.seeds[11].team, estFlag: est.g6x && est.g6x.est, loose: loose.seeds[11] && loose.seeds[11].team, pick: pick.seeds.map((t) => t.team), pickHow: pick.seeds[11] && pick.seeds[11].how, pickRank: pick.seeds[11] && pick.seeds[11].rank, ap: byAp.seeds[11] && byAp.seeds[11].team, notG6: notG6.seeds[11] && notG6.seeds[11].team, note: pick.problems.join() };
    return { g6x, seeds: now.seeds.map((t) => t.team), how: now.seeds.map((t) => t.how), out: now.firstOut.team, noNd: noNd.seeds.map((t) => t.team), ndOut: noNd.seeds.length, g6: noG6.problems.join(), noC: noC.problems.join() };
  }, [cfp25, cfpConf]);
  check("CFP field matches the Nov 3 bracket", fld.seeds.join() === "Miami,Georgia,Utah,Indiana,Alabama,Kentucky,Texas,UCLA,BYU,Ole Miss,Notre Dame,Boise State", fld.seeds.join());
  check("the Group of Six team takes seed 12 from No. 25", fld.how[11] === "Group of Six, Pac-12" && fld.out === "Ohio State", fld.how[11]);
  check("Notre Dame's bid needs a top 12 rank", fld.how[10] === "Notre Dame, top 12" && fld.ndOut === 12, fld.noNd.join());
  check("with no Group of Six team in the CFP top 25, the commissioner's pick takes seed 12", fld.g6x.pick.length === 12 && fld.g6x.pick[11] === "Boise State" && /outside the CFP top 25/.test(fld.g6x.pickHow) && /because you picked it/.test(fld.g6x.note), JSON.stringify(fld.g6x));
  check("with no team named, the highest Group of Six team in the AP poll takes it; a named non-G6 team is ignored", fld.g6x.ap === "Liberty" && fld.g6x.notG6 === "Liberty", JSON.stringify(fld.g6x));
  check("the estimate blends the AP spot and SP+ rank, so a stronger SP+ team beats a slightly higher AP team", fld.g6x.est === "Boise State" && fld.g6x.estFlag === true, JSON.stringify(fld.g6x));
  check("conference names match loosely (Pac 12 Conference, C-USA)", fld.g6x.loose === "Boise State", JSON.stringify(fld.g6x));
  check("the field warns on a missing Group of Six team and a missing conference", fld.g6.includes("Group of Six") && fld.noC.includes("Miami"), fld.g6);
  const casc = await c.evaluate(() => { const { brkPick } = window.tpBracket; let P = {}; P = brkPick(P, "f1", 9); P = brkPick(P, "q1", 9); P = brkPick(P, "q2", 4); P = brkPick(P, "s1", 9); P = brkPick(P, "t", 9); const a = Object.keys(P).length; P = brkPick(P, "f1", 8); return [a, Object.keys(P).join()]; });
  check("changing a pick clears later picks of the old winner", casc[0] === 5 && casc[1] === "f1,q2", casc.join("|"));
  const rk = (await pg.query("select value from kv where key = 'rankings'")).rows[0].value;
  await pg.query("update kv set value = $1::jsonb where key = 'rankings'", [JSON.stringify({ ...rk, cfp: { asOf: "Nov 3, 2026", teams: cfp25 }, ats: { teams: Object.entries(cfpConf).map(([team, conf]) => ({ team, conf, su: "7-1", ats: "4-4-0" })) } })]);
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  check("pickers see the Playoff Bracket tab", (await m.textContent("#poTab")).trim() === "Playoff Bracket");
  await pg.query("delete from kv where key = 'bracket'");
  await c.evaluate((l) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "bracket", lock: l }) }), new Date(Date.now() + 5 * 864e5).toISOString());
  await m.reload(); await m.waitForSelector("#app:not([hidden])");
  await m.click('nav.tabs a[data-v="playoffs"]'); await m.waitForSelector("#v-playoffs .brkfield");
  const playTxt = await m.textContent("#v-playoffs");
  check("Playoffs is the real contest: the field is set, with no for fun wording", playTxt.includes("field is set") && !/Nothing here counts|Not the real field|for fun/i.test(playTxt) && playTxt.includes("Locks"), playTxt.slice(0, 300));
  check("the field is the committee's 12, Georgia first and Boise State twelfth", (await m.locator("#v-playoffs .brkfield tbody tr").count()) === 12 && (await m.textContent("#v-playoffs .brkfield tbody tr:first-child")).includes("Georgia") && (await m.textContent("#v-playoffs .brkfield tbody tr:last-child")).includes("Boise State"));
  await m.click('.brknarrow [data-bg="f1"][data-bs="9"]');
  check("a picker can tap a winner", (await m.locator('.brknarrow [data-bg="q1"][data-bs="9"]').count()) === 1);
  const swaps = await m.evaluate(() => { const { brkSwapTeams } = window.tpBracket; const r = ["A", "B", "C"]; const one = brkSwapTeams(r, {}, 1, "Z"); const trade = brkSwapTeams(r, {}, 1, "C"); const back = brkSwapTeams(r, one, 1, "A"); return JSON.stringify([one, trade, back]); });
  check("swap math: replace, trade seeds, and undo", swaps === '[{"1":"Z"},{"1":"C","3":"A"},{}]', swaps);
  check("the Playoffs tab has no Swap teams button now that the field is set", (await m.locator("[data-brkswapmode]").count()) === 0);
  await m.waitForTimeout(900);
  const mSaved = await m.evaluate(() => fetch("/api/state").then((r) => r.json()).then((d) => d.bracket.mine));
  check("a tap saves the bracket on the server", mSaved.picks && mSaved.picks.f1 === 9, JSON.stringify(mSaved));
  const badBk = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bracket: { picks: { q1: 5 } } }) }).then((r) => r.status));
  check("a bracket pick on a team not in that game is refused", badBk === 400, String(badBk));
  await m.evaluate(() => (location.hash = "#picks")); await m.waitForTimeout(300);
  { const order = await m.evaluate(() => [...document.querySelectorAll("nav.tabs a")].filter((a) => !a.hidden).map((a) => a.dataset.v));
    check("the contest tabs sit between Picks and Standings, Award Watch first and Playoff Bracket last", order.indexOf("awards") === order.indexOf("picks") + 1 && order.indexOf("standings") === order.indexOf("playoffs") + 1, order.join()); }
  check("Picks points to the open bracket", /Playoff bracket: pick all 11 games/.test(await m.textContent("#v-picks")));
  check("the Playoffs tab has a red dot until the bracket is complete", await m.evaluate(() => document.querySelector("#poTab").classList.contains("hot")));
  await m.evaluate(() => (location.hash = "#playoffs")); await m.waitForSelector("#v-playoffs .brkfield");
  check("Playoffs has no sideways page scroll on a phone", (await m.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await c.reload(); await c.waitForSelector("#app:not([hidden])");
  await c.evaluate(() => (location.hash = "#playoffs")); await c.waitForSelector("#v-playoffs .brkfield");
  check("the field table lists 12 seeds", (await c.locator("#v-playoffs .brkfield tbody tr").count()) === 12);
  check("the phone view shows one bracket", (await c.isVisible(".brknarrow")) && !(await c.isVisible(".brkwide")));
  await c.click('.brknarrow [data-bg="f1"][data-bs="9"]');
  check("a first round pick moves the team to the quarterfinal", (await c.locator('.brknarrow [data-bg="q1"][data-bs="9"]').count()) === 1);
  await c.click("[data-brkchalk]");
  await c.fill("#brkTb", "48");
  check("Fill with higher seeds picks all 11 games", (await c.textContent("#brkMade")).includes("11 of 11"));
  check("the champion shows on the title game", (await c.textContent(".brknarrow .brkchamp")).includes("Georgia"));
  await c.waitForTimeout(900);
  await c.reload(); await c.waitForSelector("#v-playoffs .brkfield");
  check("bracket picks stay after a reload, from the server", (await c.textContent("#brkMade")).includes("11 of 11") && (await c.textContent("#brkMade")).includes("tiebreaker in"));
  check("the commissioner sees who is in before the lock", /In so far \(commissioner only\)/.test(await c.textContent("#v-playoffs")));
  {
    const G = await c.evaluate(() => { const T = window.tpRecap, G = window.tpGM; const Q = T.gmQueue().filter((x) => /^bk/.test(x.kind)).map((x) => x.kind + (x.ready ? "+" : "")); const M = G.gmModel({ kind: "bk", key: "bk:2026" }); const cv = document.createElement("canvas"); return { Q, title: M.title, games: M.games.length, h: Math.ceil(G.gmDraw(cv.getContext("2d"), M, 0)), max: G.GM_MAXH, soon: G.gmSoon(Date.parse(window.tpRecap.state.bracket.lock) - 864e5).map((x) => x.label) }; });
    check("GroupMe lists one plain opener for the postseason contests, ready, fitting an iPhone screen", G.Q.includes("bk+") && G.title === "Picks are open" && G.games === 0 && G.h <= G.max, JSON.stringify(G));
    check("the Friday card reminds pickers of the bracket when it locks within 10 days", G.soon.includes("Playoff bracket"), JSON.stringify(G.soon));
  }
  // Lock it, then results and standings.
  const bkPast = new Date(Date.now() - 60e3).toISOString();
  const adm0 = (body) => c.evaluate((b) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json().then((j) => ({ s: r.status, j }))), body);
  const early0 = await adm0({ action: "bracket", g: "f1", winner: 9 });
  check("results wait for the lock", early0.s === 409, JSON.stringify(early0));
  await adm0({ action: "bracket", lock: bkPast });
  const late = await m.evaluate(() => fetch("/api/picks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bracket: { picks: { f1: 8 } } }) }).then((r) => r.status));
  check("the server refuses a bracket save after the lock", late === 423, String(late));
  const r1 = await adm0({ action: "bracket", g: "f1", winner: 9 }); const rBad = await adm0({ action: "bracket", g: "q1", winner: 5 });
  check("the commissioner enters a winner; a team not in the game is refused", r1.s === 200 && rBad.s === 400, JSON.stringify([r1, rBad]));
  await c.reload(); await c.waitForSelector("#v-playoffs .brkfield");
  const lk = await c.textContent("#v-playoffs");
  check("after the lock: standings, results, and locked brackets", /Standings/.test(lk) && /Results/.test(lk) && /Locked/.test(lk) && (await c.locator(".brknarrow .bt:disabled").count()) > 0, lk.slice(0, 200));
  const bkSt = await c.evaluate(() => window.tpBracket.bkRank(window.tpRecap.state.bracket).map((r) => [r.pts, r.max]));
  check("standings count the right first round pick and the points still possible", bkSt.length >= 1 && bkSt.every(([p, mx]) => mx >= p) && bkSt.some(([p]) => p === 1), JSON.stringify(bkSt));
  check("a wrong pick shows red after the result", (await c.locator('.brknarrow [data-bg="f1"].on.miss, .brknarrow [data-bg="f1"].on.hit').count()) === 1);
  // Wrong pick: later rounds show the real matchup (Benton, Dec 19). Chalk has 8 over 9, and 9 won.
  const q1 = await c.locator('.brknarrow [data-bg="q1"]').evaluateAll((a) => a.map((x) => [x.dataset.bs, x.className, x.textContent]));
  check("the quarterfinal shows the team that really advanced, in blue, with the old pick crossed out", q1.length === 2 && q1.some(([s, k, t]) => s === "9" && /real/.test(k) && /PickedBYU|Picked BYU/.test(t)) && q1.some(([s, k]) => s === "1" && / on/.test(k)) && !q1.some(([s]) => s === "8"), JSON.stringify(q1));
  const deep = await c.evaluate(() => { const { brkTrees } = window.tpBracket; const F = { seeds: window.tpRecap.state.bracket.field.map((team, i) => ({ team, seed: i + 1 })) };
    const d = document.createElement("div"); const P = { f1: 8, f2: 5, f3: 7, f4: 6, q1: 8, q2: 4, q3: 2, q4: 3, s1: 8, s2: 2, t: 8 };
    d.innerHTML = brkTrees(F, { picks: P, res: { f1: 9 }, lock: true, out: new Set([8]) }); const n = d.querySelector(".brknarrow"); const a = { s1: !!n.querySelector('[data-bg="s1"][data-bs="8"]'), q: n.querySelector('[data-bg="q1"].real').textContent, tbd: n.querySelectorAll(".tbd .had").length, champ: !!n.querySelector(".brkchamp b s") };
    d.innerHTML = brkTrees(F, { picks: P, res: {}, lock: false, out: new Set() }); a.open = d.querySelectorAll(".real,.had").length; return a; });
  check("a knocked out team leaves every later round, and an open bracket is unchanged", !deep.s1 && /Picked to win/.test(deep.q) && deep.tbd === 2 && deep.champ && deep.open === 0, JSON.stringify(deep));
  check("the real first round winner is blue, not crossed out, when the pick was wrong", (await c.locator('.brknarrow [data-bg="f1"][data-bs="9"].real').count()) === 1 && (await c.locator('.brknarrow [data-bg="f1"][data-bs="8"].on.miss').count()) === 1);
  if (process.env.SHOT) { await c.evaluate(() => { const K = window.tpRecap.state.bracket, P = Object.values(K.picks)[0]; const d = document.createElement("div"); d.id = "deepShot"; d.innerHTML = window.tpBracket.brkTrees({ seeds: K.field.map((team, i) => ({ team, seed: i + 1 })) }, { picks: { ...P.picks, q1: 8, s1: 8, t: 8 }, res: { f1: 9 }, lock: true, out: new Set([8]) }); document.querySelector("#v-playoffs").append(d); }); await c.setViewportSize({ width: 1400, height: 900 }); await c.locator("#deepShot .brkwide").screenshot({ path: process.env.SHOT + "-deep.png" }); await c.setViewportSize({ width: 390, height: 844 }); await c.evaluate(() => document.querySelector("#deepShot").remove()); }
  if (process.env.SHOT) { await c.locator(".brknarrow").screenshot({ path: process.env.SHOT + "-n.png" }); await c.setViewportSize({ width: 1400, height: 900 }); await c.locator(".brkwide").screenshot({ path: process.env.SHOT + "-w.png" }); await c.setViewportSize({ width: 390, height: 844 }); }
  await adm0({ action: "bracket", g: "f1", winner: "" }); await adm0({ action: "bracket", lock: new Date(Date.now() + 5 * 864e5).toISOString() });
  check("the bracket has no sideways page scroll on a phone", (await c.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await c.setViewportSize({ width: 1400, height: 900 }); await c.waitForTimeout(100);
  check("a wide screen shows the two sided bracket", (await c.isVisible(".brkwide")) && !(await c.isVisible(".brknarrow")));
  check("the wide bracket has no sideways page scroll", (await c.evaluate(() => document.documentElement.scrollWidth)) <= 1400);
  const tabFit = await c.evaluate(() => { const n = document.querySelector("nav.tabs"); n.scrollTo({ left: 0, behavior: "instant" }); const a = [...n.querySelectorAll("a")].filter((x) => !x.hidden); const nb = n.getBoundingClientRect(), f = a[0].getBoundingClientRect(); n.scrollTo({ left: n.scrollWidth, behavior: "instant" }); const l = a[a.length - 1].getBoundingClientRect(); return { over: n.scrollWidth > n.clientWidth, first: f.left >= nb.left - 1, last: l.right <= nb.right + 1 }; });
  check("on a wide screen the commissioner's tab bar reaches its first and last tab", tabFit.first && tabFit.last, JSON.stringify(tabFit));
  await c.setViewportSize({ width: 390, height: 844 });
  // ---- Remove keeps data; Start over wipes it and runs the walk-on again ----
  const mid2 = (await m.evaluate(() => fetch("/api/state").then((r) => r.json()))).me.id;
  const adm = (body) => c.evaluate((b) => fetch("/api/admin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json()), body);
  // Class year from contests alone: each contest counts, an emptied sheet does not, and weekly standings ignore it.
  for (const [pid, t, d] of [["cAw", "award_picks", { heisman: "X" }], ["cAn", "an_picks", { ha: 1, hn: 2, fa: 3, fn: 4 }], ["cBw", "bowl_picks", { sel: { b01: "a" } }], ["cBk", "bracket_picks", { picks: { f1: 8 } }], ["cNo", "bracket_picks", { picks: {}, tb: 40 }], ["cNoAw", "award_picks", { tb: 2000 }]])
    await pg.query(`insert into ${t} (player_id, season, data) values ($1, 2026, $2::jsonb)`, [pid, JSON.stringify(d)]);
  const cseas = await c.evaluate(() => fetch("/api/state").then((r) => r.json()).then((s) => ({ c: s.classOf, p: s.pickedIn })));
  check("any contest entry gives the Redshirt class; an empty one does not", ["cAw", "cAn", "cBw", "cBk"].every((k) => cseas.c[k] === 2026) && !cseas.c.cNo && !cseas.c.cNoAw, JSON.stringify(cseas.c));
  check("a contest only picker stays off the season table", !["cAw", "cAn", "cBw", "cBk"].some((k) => cseas.p.includes(k)));
  for (const t of ["award_picks", "an_picks", "bowl_picks", "bracket_picks"]) await pg.query(`delete from ${t} where player_id like 'c%' and length(player_id) < 6`);
  await pg.query(`insert into bracket_picks (player_id, season, data) values ($1, 2026, '{"picks":{"f1":8}}'::jsonb) on conflict (player_id, season) do nothing`, [mid2]);
  const early = await adm({ action: "startOver", id: mid2 });
  check("Start over needs a removed picker", !early.ok && /Remove the picker first/.test(early.error), JSON.stringify(early));
  await adm({ action: "setRemoved", id: mid2, removed: true });
  check("Remove keeps the picks", (await pg.query("select count(*)::int n from picks where player_id = $1", [mid2])).rows[0].n > 0);
  await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
  await c.evaluate(() => { document.querySelectorAll('#v-commish details[data-sec]').forEach((d) => (d.open = true)); });
  await c.click('[data-mbf="removed"]'); await c.waitForTimeout(100);
  const gone = c.locator(".mbitem", { hasText: "Mike" }); await gone.locator(".mbrow").click();
  await gone.locator('[data-dact="startover"]').click();
  check("Start over asks for a second tap", (await gone.locator('[data-dact="startover"]').textContent()).includes("Tap again"));
  await c.evaluate(() => window.tpRecap.renderCommish && window.tpRecap.renderCommish());
  await c.evaluate(() => { document.querySelectorAll('#v-commish details[data-sec]').forEach((d) => (d.open = true)); });
  check("a Commish redraw keeps Start over armed", (await gone.locator('[data-dact="startover"]').textContent()).includes("Tap again"));
  await gone.locator('[data-dact="startover"]').click(); await c.waitForTimeout(600);
  const rows = async (t) => (await pg.query(`select count(*)::int n from ${t} where player_id = $1`, [mid2])).rows[0].n;
  const pl = (await pg.query("select name, setup_done, removed from players where id = $1", [mid2])).rows[0];
  check("Start over wipes picks, history, and engagement", (await rows("picks")) === 0 && (await rows("pick_history")) === 0 && (await rows("engage")) === 0);
  check("Start over wipes contest entries, so the class badge goes too", (await rows("award_picks")) + (await rows("an_picks")) + (await rows("bowl_picks")) + (await rows("bracket_picks")) === 0);
  check("Start over clears the profile and restores the picker", pl.name === "" && !pl.setup_done && !pl.removed, JSON.stringify(pl));
  await m.reload(); await m.waitForSelector("#loginForm:not([hidden])");
  check("Start over signs the picker out", await m.isVisible("#loginForm"));
  await m.fill("#loginPhone", "2145550123"); await m.fill("#loginPin", pin2); await m.click("#loginBtn");
  await m.waitForSelector("#welcomeCard:not([hidden])");
  check("the same PIN logs in and the walk-on runs again", (await m.textContent("#welcomeCard")).includes("You made the roster"));
  // ---- PIN change signs out other devices; wrong guesses at the same moment all count (item 62) ----
  {
    const m2 = await newPage(); await m2.goto(BASE);
    const call = (p, b, path = "/api/auth") => p.evaluate(([b, path]) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.status), [b, path]);
    const st = (p) => p.evaluate(() => fetch("/api/state").then((r) => r.status));
    await call(m2, { action: "login", phone: "2145550123", pin: pin2 });
    const before = await st(m2);
    const ch = await call(m, { action: "pin", current: pin2, newPin: "135790" });
    check("a PIN change signs out the other device and keeps this one", before === 200 && ch === 200 && (await st(m2)) === 401 && (await st(m)) === 200, JSON.stringify([before, ch]));
    await call(m, { action: "pin", current: "135790", newPin: pin2 });
    const m3 = await newPage(); await m3.goto(BASE);
    await Promise.all(Array.from({ length: 6 }, () => call(m3, { action: "login", phone: "2145550123", pin: "000001" })));
    const fc = (await pg.query("select fail_count from players where phone = '2145550123'")).rows[0].fail_count;
    check("wrong PINs sent at once each count", fc === 6, String(fc));
    await pg.query("update players set fail_count = 0 where phone = '2145550123'");
    await m2.context().close(); await m3.context().close();
  }
  // ---- the Computer: new model, inputs, switch, flip alert ----
  {
    const ev = await c.evaluate(() => {
      const { roboEval } = window.tpRobo;
      const base = { away: "Florida", home: "Georgia", neutral: true };
      const a = roboEval({ ...base, homeLine: -7.5, modelLine: -7.5 }, { mkt: -10 });
      const b = roboEval({ ...base, homeLine: -6.5, modelLine: -6.5 }, { mkt: -8 });
      const d = roboEval({ ...base, homeLine: -7.5, modelLine: -6 }, { sp: [10, 20], vs: [80, 85] });
      return { a, b, d };
    });
    check("The Computer follows the market when the ratings sit on our line", ev.a.side === "home" && Math.abs(ev.a.s + 1.5) < 0.01, JSON.stringify(ev.a));
    check("The Computer adds a little when its line crosses 7", Math.abs(ev.b.s + 1.4) < 0.01, JSON.stringify(ev.b));
    check("The Computer blends three ratings and counts who agrees", ev.d.side === "away" && ev.d.cons === -7 && ev.d.agree === 2 && ev.d.n === 3, JSON.stringify(ev.d));
    await c.reload(); await c.waitForSelector("#app:not([hidden])"); await c.evaluate(() => (location.hash = "#commish")); await c.waitForTimeout(300);
    await c.evaluate(() => { document.querySelectorAll('#v-commish details[data-sec]').forEach((d) => (d.open = true)); });
    {
      const panel = await c.textContent('[data-sec="robo"]');
      check("the the Computer section shows the bands and the model scoreboard, no old vs new", /Confidence bands/.test(panel) && /Model scoreboard/.test(panel) && !/old vs new/i.test(panel) && !/Field goal:/.test(panel), panel.slice(0, 300));
      check("week bands read as counts when a week has inputs", !/Week \d+\./.test(panel) || /Bands: \d+ heavy, \d+ leans, \d+ slight, \d+ coin flip\./.test(panel), panel.slice(0, 300));
    }
    await c.evaluate(() => (location.hash = "#rules")); await c.waitForTimeout(300);
    check("Rules show only the new the Computer text", await c.evaluate(() => !document.querySelector("#roboRulesNew").hidden && !document.querySelector("#roboRulesOld")));
    const flip = await c.evaluate(() => {
      const g = { id: "x1", slot: 1, away: "Florida", home: "Georgia", neutral: true, homeLine: -7.5, modelLine: -7.5 };
      const w = { id: "2099-w01", games: [g], robo: { v: 2, first: { g: { x1: { mkt: -7.5 } } }, last: { g: { x1: { mkt: -11 } } } } };
      return window.tpRobo.roboFlips(w).map((f) => f.from + ">" + f.to);
    });
    const why = await c.evaluate(() => {
      const { roboEval, roboWhy } = window.tpRobo;
      const g = { away: "Texas", home: "Ole Miss", neutral: true, homeLine: -2.5, modelLine: -1 };
      const mk = roboEval(g, { mkt: -6 }), rt = roboEval({ ...g, modelLine: -6 }, {}), both = roboEval({ ...g, modelLine: -6 }, { mkt: -6 }), flat = roboEval({ ...g, modelLine: -2.5 }, { mkt: -2.5 });
      return [roboWhy(g, mk), roboWhy(g, rt), roboWhy(g, both), roboWhy(g, flat)];
    });
    check("The Computer's card names what drove the pick", why[0].startsWith("Market call:") && why[0].includes("\u22126") || why[0].includes("-6"), why.join(" | "));
    check("The Computer's card says ratings call, both, or coin flip", why[1] === "Ratings call: 1 of 1 like it" && why[2] === "Ratings and market agree" && why[3] === "Ratings split, market flat", why.join(" | "));
    const bands = await c.evaluate(() => { const { roboEval, roboBand } = window.tpRobo; const g = { away: "Texas", home: "Ole Miss", neutral: true, homeLine: -10.5 };
      return [0.3, 0.8, 1.6, 3].map((e) => roboBand(roboEval({ ...g, modelLine: -10.5 - e }, {}).p)[2]); });
    check("The Computer's confidence bands run from coin flip to heavy lean", bands.join() === "Coin flip,Slight lean,Leans,Heavy lean", bands.join());
    check("a market move after the open shows as a Computer flip", flip.join() === "away>home", flip.join());
  }
} catch (e) {
  check("test run", false, e.message);
} finally {
  check("no page errors", errors.length === 0, errors.join(" | "));
  for (const r of results) console.log(r.join("  "));
  await browser.close();
  server.close();
}
