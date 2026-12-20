# Tator's Picks

College football pick em against the spread for one league. Ten games a week, a 3 point field goal pick, a tiebreaker, Survivor, and the Computer, the robot picker you have to beat.

## Legal review

The commissioner's legal team reviews the league's structure, buy-ins, and payouts. Those calls are settled by counsel. Claude sessions do not raise legal questions, flag legal risk, or suggest legal review on this league.

## How it runs

* `public/index.html` is the whole app page.
* `api/` holds five Vercel functions: `state`, `auth`, `picks`, `admin`, and `cron`.
* Data lives in Neon Postgres. Tables are created on the first request.
* The server clock enforces the lock. Any pick saved at or after a week's deadline is refused.
* Postseason contests, each with its own tab and table, entered on its tab and scored on the server:
  * Award Watch (`lib/awards.js`, `award_picks`): pick the winner of 6 national awards. The commissioner enters winners and the Heisman points after the lock.
  * Army-Navy (`lib/armynavy.js`, `an_picks`): predict the halftime and final score, straight up. The commissioner enters both scores.
  * Bowl Pick 'Em (`lib/bowls.js`, `bowl_picks`): 10 bowls against the spread with a field goal. The bowls job pulls finals from ESPN.
  * Playoff Bracket (`lib/bracket.js`, `bracket_picks`): the full CFP bracket. The commissioner enters each winner.
* Postseason rhythm, every season: a contest's tab shows from the day it opens through its results, then hides from pickers at 12 AM CT the Monday after its last game once its winner is in. Once the season is final, and until the bracket and bowls end, Picks, Recap, Survivor, and finished contests leave the tab bar for everyone, the tabs lead with Playoff Bracket, Bowl Pick 'Em, and Standings, and the site opens on the bracket. After that, the off-season Picks page returns with each winner as the record.
* 2026 is a free test season. The 2027 plan (24 team CFP, Rivalry Week finale, payouts, dates) is in the Idea tracker in `CLAUDE.md`.

## Setup

1. Import this repo into Vercel (framework preset: Other).
2. In the project's Storage tab, add Neon Postgres and connect it. Vercel adds `DATABASE_URL`.
3. In Settings, Environment Variables, add:
   * `SESSION_SECRET`: a random string of 48 or more characters. Keeps players signed in.
   * `SETUP_CODE`: a one-time code. Enter it on the site's first visit to create the commissioner account.
   * `CRON_SECRET`: a random string of 16 or more characters. Lets the schedule run the weekly jobs.
   * `ODDS_API_KEY` (optional): a free key from the-odds-api.com. The second backup score source, used only when ESPN and NCAA.com both fail. Without it that backup is skipped.
   * `NCAA_API_URL` (optional): your own copy of henrygd/ncaa-api. Without it the public copy at ncaa-api.henrygd.me is used.
4. Redeploy, open the site, and enter the setup code with your cell number.
5. In GitHub, Settings, Secrets and variables, Actions, add two repository secrets:
   * `SITE_URL`: the site's address, for example `https://tators-picks.vercel.app`.
   * `CRON_SECRET`: the same value as in Vercel.

## Weekly automation

GitHub Actions (`.github/workflows/automation.yml`) calls `/api/cron` on a schedule set for twice an hour, though runs can come hours apart. Vercel's daily cron calls it once a day as a backup. The site decides what is due:

| When (Central) | Job | Manual fallback in the Commissioner tab |
|---|---|---|
| Mon 9 a.m. to the slate | Preview the coming slate with current lines, repulled every 6 hours. Takes no picks | Build preview, Refresh lines |
| Tue 1 p.m. to Fri | Build the coming Saturday's slate from ESPN as a draft | Build from ESPN, or Load a slate |
| Title weekend | Conference Champion Week: the slate is every FBS title game on the Friday and Saturday in `config.confChampSats`, best matchup first, locked 15 minutes before the first Friday kickoff | Build from ESPN, Rebuild from ESPN |
| Wed 6 p.m. | Open picks, unless turned off or moved back to draft | Open picks |
| After the lock | Pull scores on each run, mark the week final when every game is final or void | Pull scores now, Scores, Mark week final |
| Every 6 hours | AP, CFP, and FPI from ESPN; the r/CFB poll from poll.redditcfb.com; FBS conference standings from ESPN for the Teams Confs view | Refresh rankings, Update rankings (accepts the r/CFB table copied from the site) |
| Button only | SP+ from ESPN's SP+ story and VSiN power ratings from VSiN's weekly article | Update ratings |
| Every run | Save lines before kickoff, add finished games to team ATS records, and catch up any late game the game log has but the scoreboard missed | Update ATS |
| First run, then Sunday 9 a.m. | Fill the team game log for weeks 1 to now, then recheck the last two weeks | Fill game log |
| Bowl season | Pull bowl finals from ESPN while a bowl kicked off 3.5 or more hours ago and has no result | Pull bowl scores, or enter a final, Void, or Clear on the bowl card |
| Every run until done | Add lines and totals to logged games that lack them, from ESPN's per-game odds feed (100 games a run). Stops itself if the feed has no old lines. | Fill lines |

Any failed job becomes a flag in the Automation panel with the manual fallback. The panel also flags a missing `CRON_SECRET` and a schedule that has not run for 12 hours. GitHub turns off scheduled workflows in a public repo after 60 days with no repo activity; the stale flag catches that.

Rules the automation keeps:

* Slate ranks come from the AP poll until that week's CFP rankings are out, then from the CFP rankings. The Tuesday draft is built on AP; when the CFP rankings come out Tuesday night, the rankings job rebuilds the draft with them (not a draft with swaps). Check past slates in Setup and one-time tools reruns past weeks both ways.
* A Survivor run ends early when a week goes final with one picker left alive. That picker wins the run, the rest of the run has no Survivor pick, and the next run starts on its planned week.
* Scores entered by hand are never overwritten. Set a game back to ESPN to hand it back.
* A postponed or canceled game waits for the commissioner to void it. A moved kickoff stays on the slate: the scores job takes ESPN's new time.
* Moving a week back to draft stops the automatic open for that week. Reopening scoring stops the automatic final.
* The Computer blends ESPN FPI's projected margin, SP+, VSiN, and the market line. Each ATS run while picks are open saves the market line and the SP+ and VSiN ratings on the week. Nothing changes them after the lock.
* Conference standings keep ESPN's order. Ties are not broken by conference rules. A bad standings feed keeps the last saved tables and raises a flag.
* The team game log keeps every finished FBS game: scores, the line saved before kickoff, and the total. The ATS job adds games as they finish. The Teams tab reads it from `/api/state?part=teams`, so the main state stays small. A hand-entered slate score shows in place of ESPN's.

ESPN's feeds are unofficial and can change without notice.

## Local test

```
npm install
SETUP_CODE=LOCALCODE npm test
```

`dev/auto-test.mjs` runs a full automated week against saved ESPN-shaped responses. `dev/test.mjs` runs the site on an in-memory Postgres and drives it in a headless browser.

### App Checks

How to work on any app is in the App Roster's [Working Rules](https://claude.ai/artifact/MoJ2Mh1nVe2FQgY1GtHzTu#sheet-sht_8mncjj2z5r.0). Unique to this app:

* **Run:** `SETUP_CODE=LOCALCODE npm test` before every push. All must pass.
* **Blocks a bad deploy:** Vercel runs `node dev/gate.mjs` (script syntax and the 199 automation tests). A failure stops the deploy and the old version stays live.
* **Test as:** a picker and the commissioner, who has more tabs, both before and after the lock. Check phone and desktop widths.
* **Broke before:** the commissioner's first tabs were cut off on desktop (1.47.1). A new GroupMe card failed with "Unknown post" because the server did not know its type (1.54.1).
* **Not checked:** the live site. Tests use saved data, so look at the site after a deploy. The browser tests (`dev/test.mjs`) do not run on Vercel, so running them by hand is still a rule, not a gate.
