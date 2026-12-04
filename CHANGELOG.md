# Tator's Picks: changelog

Every shipped feature and fix, newest first. Ideas not built yet are in the Idea tracker in `CLAUDE.md`. When an item ships, it moves from the tracker to here.

**Times** are US Central, taken from git. **Commit** is the rollback point: `git revert <commit>` undoes that change.

**Version:** 1.x is a feature. 1.x.y is a fix or small polish.

**Effort** is lines of code changed, not hours or token cost:
- S: under 50 lines
- M: 50 to 299 lines
- L: 300 lines or more

## Shipped

| Version | Date | Area | Change | Effort | Lines | Commit |
|---|---|---|---|---|---|---|
| 1.64 | Dec 4, 2:45 PM | Picks, Standings, Playoffs, Rules | Rivals now pair up from the top of the standings (1st with 2nd, 3rd with 4th), so your rival has you as theirs. The ahead of the Computer count matches the table order, ties included. The Playoffs field keeps a Group of Six team when none is in the CFP top 25 (Boise State, the committee's named team), as the 12 seed | S | 70 | `98b91e7` |
| 1.63 | Dec 4, 2:10 PM | Commish | Engagement: switch the window between Today, 7 days, 30 days, and All time, and sort by Most active, Last seen, or Weeks in. New Weeks in column shows sheets turned in this season ("4 of 6", Iron Man marked, None at the bottom). Daily counts start Dec 4 | S | 90 | `6f1320a` |
| 1.62 | Nov 29, 9:30 AM | Automation, Picks, GroupMe, Rules | Conference Champion Week (item 1): the Dec 5 week's slate is every FBS conference title game on Friday and Saturday, best matchup first (game 1 is the tiebreaker), with one lock 15 minutes before the first Friday kickoff. Line refresh and scores read both days. GroupMe's Set your lineup, Last call, and Locked cards move a day earlier. Rules moved it from Contests still to come into the live rules | M | 260 | `e40db59` |
| 1.61 | Nov 29, 8:40 AM | Survivor, Rules | A Survivor run ends early when a week goes final with one picker left alive before the run's last week. That picker wins the run then and gets the skull; the rest of the run has no Survivor pick, and the next run starts on its planned week. The Survivor tab, Standings box, recap, and Final card say so | S | 140 | `5cf4ec8` |
| 1.60 | Nov 28, 10:50 AM | Automation, Rules, Commish | The slate ranks teams by the CFP rankings once that week's are out, and by the AP poll before that. The Monday preview and the Tuesday build stay on AP; when the CFP rankings come out Tuesday night, the draft rebuilds itself with the CFP ranks before picks open (a draft with swaps is left alone, with a flag). Rules say so. Setup and one-time tools adds Check past slates: what the CFP ranks would have changed on each final week | M | 226 | `8fbfa1c` |
| 1.59.4 | Nov 26, 8:46 AM | Awards, Picks | The gold Award Watch banner leaves the top of Picks once Award Watch locks (no more "Award Watch is locked. See everyone's picks."). It still shows while picks are open. The Awards tab is unchanged | S | 8 | `1b197ea` |
| 1.59.3 | Nov 23, 7:25 AM | Automation | The ATS job keeps the first line and total it sees for each FBS game (kv `atsAuto.first`) beside the last one, and never changes it. Makes a real backtest of the Computer's market half possible next season (item 47) | S | 8 | `fdf2b0b` |
| 1.59.2 | Nov 23, 7:25 AM | Login | Item 62: each wrong PIN counts in one database step, so guesses sent at the same moment all count, and only one sets the 15 minute pause. Changing your PIN signs out your other devices and keeps this one signed in | S | 29 | `fdf2b0b` |
| 1.59.1 | Nov 23, 7:25 AM | Commish, Automation | Item 63: commissioner changes to a week, the config, rankings, or automation status wait for a running job (up to 20 seconds) instead of racing it, so a hand score can no longer be overwritten by the scores job. If the job is still running, nothing saves and the message says to try again in a minute | S | 41 | `fdf2b0b` |
| 1.59 | Nov 23, 7:25 AM | Picks, Standings, Recap, Rules | Item 54, Humans vs the Computer: the league's combined ATS win rate against the Computer's. Picks shows the season line before the lock; after the lock, one "This week vs" box holds your rival, the Computer, and the league this week, all live. Standings and the Recap add the line, and Rules explains it | M | 33 | `fdf2b0b` |
| 1.58.1 | Nov 21, 7:45 PM | Commish | Test backup scores button in Setup and one-time tools: pulls NCAA.com and The Odds API for the newest week and reports what matched, with a sample score. Saves nothing | S | 60 | `fc5e282` |
| 1.58 | Nov 21, 7:30 PM | Automation, Picks | Backup score sources: when ESPN fails or is resting after a block, the scores job takes scores from NCAA.com (quarter and clock included), then The Odds API (needs `ODDS_API_KEY`, no game clock). Names map to ours, mascots dropped. During ESPN's rest, page visits keep running scores through the backups without calling ESPN. The job message, an Automation flag, the public log, and the Scores updated line name the source | L | 330 | `f9899d1` |
| 1.57.2 | Nov 21, 4:10 PM | Automation | A 403 or 429 from ESPN now pauses page visit runs for 60 minutes (doubling on each block in a row, up to 4 hours) instead of turning the switch off. Any scheduled run, page visit, or button run where ESPN answers ends the pause. Cause: the 1 PM 403 turned page visits off, GitHub then ran only once (1:50 PM, which worked), and scores went stale | S | 120 | `c141638` |
| 1.57.1 | Nov 21, 1:20 PM | Commish | Pull scores now also sits in This week while the week is locked, beside Mark week final. It was only at the bottom of the folded Scores section, below all 10 score rows | S | 4 | `0f35b13` |
| 1.57 | Nov 21, 12:30 PM | Commish, Picks | Enter sheet: in League members, the commissioner can enter or replace a picker's sheet while picks are open or after the lock (never a final week, never his own). Tap sides, or type team names and tap Fill (mascots fine, FG marks the field goal, misses and both-sides clashes listed). Same checks as a picker's save, Survivor conference lock included. After the lock it saves as a late sheet: the public log says "Entered a late sheet", the pick history says "Entered by the commissioner after the lock", and the sheet keeps `late: true` for a future recap joke. Picker saves after the lock are still refused | M | 190 | `e39e581` |
| 1.56 | Nov 20, 5:10 PM | Awards | Black and gold awards night look: marquee hero with chasing bulbs, gold cup, dress code row, and ballots seal pill; run of show (ballots seal, finalists, awards show, Heisman night); admit one ticket for the count; black award cards with gold corners, Category N of 6, The nominees, gold picks, glowing winner; red carpet closing banner | M | 90 | `449ebb5` |
| 1.55.1 | Nov 20, 9:02 AM | Awards, Pickers | Every extra contest gives a career stat. Award Watch: once all six winners are in, the server saves the champion (Heisman points break a tie, exact ties share) and Career wins shows an Award Watch wins tile. Army-Navy wins tile added beside Bowl and CFP, ready for when that contest is built. Awards tab and Career wins note say so | M | 74 | `5cdb07e` |
| 1.55 | Nov 20, 8:47 AM | Rules, Awards, GroupMe | Payout plan revised: season 30 / 10 / 5, Conference Champion Week 5%, Award Watch 1% (from 2027), Bowl winner only 5%, CFP 10 / 5; the calculator adds Award Watch. Award Watch tiebreaker: guess the Heisman winner's total points (blank = 0), commissioner enters the real total after the lock, standings rank by the smaller miss and show a TB column. The tab dot and banner wait for the tiebreaker too. The Monday last call card's fun row names the tiebreaker | M | 148 | `e7554ce` |
| 1.54.1 | Nov 20, 8:06 AM | GroupMe | Posted and Skipped work on the Friday Set your lineup card. The server did not know its key and answered Unknown post | S | 3 | `b16eccf` |
| 1.53.2 | Nov 18, 8:45 PM | All tabs | Robo-Sharp is now The Computer everywhere pickers see it: Picks, pick columns, Standings, Recap, Pickers (Beat the Computer), Survivor, Matchup, Rules, Awards, GroupMe cards, Commish, and the job messages. Code names stay the same | M | 140 | `2e303bb` |
| 1.54 | Nov 19, 4:25 PM | GroupMe | Friday Set your lineup card between Picks live and Last call: ready Friday until the lock, sheets in count (or Everyone's in), Survivor alive, any special contest locking within 10 days (Award Watch this week), and the slate with kickoff times. Best time Fri 12:15 PM, Friday dot, app pop-up, Demo view | M | 67 | `60b03d9` |
| 1.53.1 | Nov 18, 7:25 PM | All tabs | Around the league tiles are back at the bottom of every standing tab (Picks, Standings, Recap, Survivor, Pickers, Teams, Playoffs, Rules, Profile), each linking to the other 8. None on Commish, GroupMe, Demo, Scoreboard, or the contest tabs | S | 12 | `4d92d39` |
| 1.53 | Nov 18, 7:20 PM | GroupMe, Standings, Demo | Item 66: tapping Posted saves the exact GroupMe card, and each picker sees it once per device, full screen, on their next visit (expiry per card, other pop-ups win, the posted Picks live card replaces the Picks are live pop-up, never the commissioner or rookies). GroupMe shows Seen in the app by N of M. Demo tab gets card pop-up views. Standings and Pickers show a 💀 for each Survivor run won this season (💀×N). Award Watch tab opens now count in Engagement | M | 190 | `9cc43e5` |
| 1.52.1 | Nov 18, 7:05 PM | Awards, GroupMe | A gold Award Watch banner at the top of Picks links to the Awards tab (picked count and lock, then everyone's picks, then standings), replacing the Picks notice. GroupMe adds an Award Watch last call card (ready Mon, lock day) and a locked card (ready after the lock, most picked per award and lone wolves) | M | 77 | `2d4ec20` |
| 1.52 | Nov 18, 6:50 PM | Awards, GroupMe | Award Watch (item 65) opens to every login. Picks save on the server by name, the server clock locks it Mon Nov 23 at 10 PM CT, splits and values show after the lock, and the commissioner enters winners on each card. Red tab dot and a Picks notice until your six are in. GroupMe gets a one-off Award Watch card, best posted Thu 12:15 PM | L | 323 | `4dd527e` |
| 1.51.2 | Nov 18, 5:55 PM | GroupMe, Awards | GroupMe slate cards no longer show unranked teams as #99. Award Watch locks Mon Nov 23 at 10 PM CT, before the Nov 24 finalist cut | S | 14 | `581e533` |
| 1.51.1 | Nov 18, 1:53 PM | Awards | Award Watch now lists each award's projected top 10, most likely first, from the Nov 10 to 17 semifinalist lists, Heisman markets, Coach of the Year coverage, and stats. Stand-ins are gone. Robo-Sharp takes each top pick | S | 35 | `655e4eb` |
| 1.51 | Nov 18, 12:49 PM | Awards (new, commissioner only) | Item 65 prototype: Award Watch. Pick the winner of 6 awards (Heisman, Davey O'Brien, Doak Walker, Biletnikoff, Bednarik, Coach of the Year) from sample candidates. League contrarian scoring: a right pick is worth pickers ÷ pickers who took that winner. Values show after the lock. Robo-Sharp takes every favorite, unranked. Before lock / After lock / Final preview with sample pickers. Picks save on this device only | M | 102 | `3beb2aa` |
| 1.50.3 | Nov 18, 10:53 AM | Teams | Confs: every conference folds, closed by default, with the leader's chip and conference record on the closed row. Tap to open; opened conferences stay open across refreshes. Picking one conference in the filter opens it | S | 35 | `6db34c9` |
| 1.50.2 | Nov 17, 9:03 PM | GroupMe | While next week is a draft, the GroupMe list shows its Picks live, Last call, Locked, and Final posts ahead as dashed rows with their best times. They draw once picks open Wednesday, since games and lines can still change | S | 26 | `a4fa447` |
| 1.50.1 | Nov 17, 6:11 PM | Teams | Confs: the conference filter now lists ESPN's own conference names (it did not work live); independents sit last, grayed, with no conference columns; every Teams filter select lets go of focus so the page redraws | S | 37 | `a9795b0` |
| 1.50 | Nov 17, 5:11 PM | Teams, Automation | Item 64: Confs view on Teams with ESPN's conference standings, one table per conference: Conference W-L, Pct, PF, PA, then Overall W-L, Pct, PF, PA, Home, Away, AP rank before each team. Sorted by conference Pct like ESPN; ties keep ESPN's order and the About this note says that order is not official. Read by the rankings job (one ESPN call per run, saved only on change); a bad feed keeps the last tables and flags. Phones show rank and chip in a fixed team column and scroll the numbers, like ESPN. Tap a team for its card | M | 172 | `5051ceb` |
| 1.49.1 | Nov 17, 4:34 PM | Automation | Late games: a late Saturday game that finished after ESPN rolled its scoreboard to the next week now reaches team ATS records. The ATS job adds any finished game from the team game log it has not counted yet, with the line saved before kickoff. No extra ESPN call; each catch up shows in the public log. Clears the last code open item | M | 50 | `728d0b6` |
| 1.49 | Nov 15, 9:30 PM | Survivor | Item 10: Survivor runs. Run 1 closed after the Nov 14 week (Matt O champion); Run 2 (Nov 21, Nov 28, Conference Champion Week) starts everyone alive with the conference lock: each pick burns its team's conference, Independents are one group, free pick when nothing is legal. Server enforces it and saves the burned conference on the pick. Sheet grays out burned teams. Survivor tab Run 1 / Run 2 switch. Each run won is a career Survivor win. Robo-Sharp follows the lock. GroupMe Picks live announces the run. Rules page explains it | L | 330 | `09404e3` |
| 1.48 | Nov 15, 7:55 PM | GroupMe | Final card: fixed the Survivor line (a lone survivor now wins outright, not "sharing it"; two or more are co-champions); more pizzazz: "That's a wrap!", confetti, colored fact boxes, a Hot week row, medals on season leaders, exclamations | M | 60 | `9b27a5e` |
| 1.47.2 | Nov 14, 11:52 AM | Automation | Moved kickoffs: the scores job now takes ESPN's kickoff time for a slate game that was delayed or pushed to another day, so the times, the kickoff order, and page visit score pulls stay right; the game stays on the slate and the public log notes the change | S | 9 | `8d25af7` |
| 1.47.1 | Nov 13, 2:53 PM | Desktop layout | Tab bar fix: on wide screens the commissioner's tabs no longer cut off the first tabs (Picks, Standings, Recap); the bar scrolls from its first tab to its last | S | 3 | `4429aaa` |
| 1.47 | Nov 12, 8:05 PM | Phone layout | Tab bar: thicker, bordered card bar with round arrow buttons that show when more tabs sit off either edge; tap to scroll | S | 30 | `16a13f3` |
| 1.46 | Nov 12, 7:10 PM | Commish | Demo tab, commissioner only: plays features with made up data. First demos: sealed sheet (big week, rough week, replay my latest final week) and the live result card (field goal final, two finals) | M | 95 | `38c11a8` |
| 1.45 | Nov 12, 6:55 PM | Phone layout | Screen review fixes: one row tab bar, game 1 on the first Picks screen (natural height notices, Sheets in under the games, recap link in the countdown bar), tiles on Picks only, full names plus emoji chips under each game with All names, two line Standings tables on phones, You line on Standings, one season rank rule for Recap and Your week (fixes conflicting ranks), Survivor grid opens at the newest week, tiebreaker box reads as a field, earned career tiles only, top six teams with Show all | M | 158 | `5ba6813` |
| 1.44.6 | Nov 12, 4:01 PM | Site | Site icon: the gold ring football badge for browser tabs, bookmarks, and the iPhone home screen | S | 6 | `2a6dd6f` |
| 1.44.5 | Nov 12, 1:38 PM | GroupMe | Passed and Skipped are one status ("Skipped"); the two About this notes merged into one | S | 8 | `6e7f10d` |
| 1.44.4 | Nov 12, 1:35 PM | GroupMe | Gray Skipped button under Posted: marks a post done without posting, moves the queue on, clears the dot, Undo skipped to reverse. Unmarked posts whose moment passed now read "Passed" | S | 32 | `e1e6216` |
| 1.44.3 | Nov 12, 1:27 PM | Tabs, GroupMe | Bowl Blitz and Army-Navy lose their red dot for now; the GroupMe dot shows only on a posting day (Wed, Sat, Sun) while that day's post is ready and not marked Posted | S | 30 | `28f76be` |
| 1.44.2 | Nov 12, 1:17 PM | Everywhere, Survivor | Full picker names everywhere (pick columns, recap, rival lines, GroupMe cards); Survivor picks by week runs oldest to newest, left to right | S | 11 | `58fae0f` |
| 1.44.1 | Nov 12, 12:12 AM | GroupMe | Best time to post on each card (Preview Mon 12:15 PM optional, Picks live Wed 8:30 PM, Last call Sat 8:15 AM, Locked Sat 10:20 AM, Final Sun 12:15 PM) with the reason; queue rows show the best time; Posting times note with times to avoid | S | 19 | `0940a20` |
| 1.44 | Nov 12, 12:05 AM | Picks, Standings, Recap, Survivor, Pickers, GroupMe | Cleanup batch: "Picks Lock On" and a full width status bar; rival 👿, belt, and Sheets in (full names) notices in one look and height; legend moved under the games. Standings: awards column (belt for the winner, 🤏 for second), marks column on the season table, whole number Pct, Weekly titles by picker, chips on Beat the bot, removed pickers hidden from pickers, brighter Survivor box. Recap: colored Your week tiles and two rotating personal facts. Survivor header emojis. Classes fold closed. GroupMe Copy text is now Copy URL | M | 162 | `8274cf8` |
| 1.43 | Nov 11, 11:17 PM | Picks, Standings, Pickers, Recap | Payoff batch from the dopamine review: sealed sheet reveal (flip each pick, field goal last) (item 49); field goal moment, It's good! +3 or No good (item 50); the belt for last week's winner (item 51); near miss lines in Your week (item 52); rank arrows on Standings (item 53); hot hand, 7+ correct is a hot week, 2+ straight is a heater (item 56); week dropdown on Standings (item 40) | M | 177 | `58f4db2` |
| 1.42.3 | Nov 11, 8:56 PM | GroupMe | Cards sized for iPhone: 1179 px wide, each fits the 9 by 19.5 screen; the slate becomes a two column tile grid; tighter spacing; Picks live drops the field goal reminder row | S | 83 | `66408f1` |
| 1.42.2 | Nov 11, 8:42 PM | GroupMe | One fun fact row per card in a gold box (Leader watch, league ATS record, Lone wolf, Robo-Sharp watch); Copy text ends with the site link | S | 26 | `0538fec` |
| 1.42.1 | Nov 11, 8:07 PM | GroupMe | The card is now a 1080 px image drawn in the app's look, fully centered, with Save or share image (phone share sheet: save to Photos or send to GroupMe), Copy image, and Copy text; icon and label share a line so cards are shorter | M | 226 | `f3ae978` |
| 1.42 | Nov 11, 7:33 PM | GroupMe (new), Commish | Commissioner-only GroupMe tab: one screenshot-ready announcement card at a time (Preview, Picks live, Last call, Locked, Final and recap) with live facts; Posted saves on the server and brings up the next post; Undo posted; week list to revisit any card (item 35, part) | M | 183 | `ba5890b` |
| 1.41.1 | Nov 7, 1:05 PM | Scoreboard | Filter buttons drop the game counts on Top 25 and All FBS | S | 5 | `ec00c86` |
| 1.41 | Nov 7, 12:54 PM | Scoreboard (new), Commish Engagement | Game day Scoreboard tab: one screen tile grid, Our 10 / Top 25 / All FBS, live first, your pick and cover odds on our games, ESPN line cover on the rest; day board saved from the scores job's existing pull (item 48) | M | 153 | `697f5d7` |
| 1.40 | Nov 6, 9:50 PM | Standings, Pickers, Recap, Rules | Drop worst week: lowest regular week comes off the season total once 5 regular weeks are final; Current points and If it ended today views; missed weeks count a tiebreaker guess of 0 (item 42) | M | 105 | `1d9632c` |
| 1.39.2 | Nov 6, 6:40 PM | Picks | Bad beat tag on a lost pick that missed by 1.5 or less, matching the Pickers stat (item 29) | S | Shared, 62 | `c849bf5` |
| 1.39.1 | Nov 6, 6:40 PM | All tabs, Commish | Info buttons: long explanatory notes fold behind a small "About this" button and stay open on redraw; status notes stay visible (item 43) | S | Shared, 62 | `c849bf5` |
| 1.39 | Nov 6, 6:40 PM | Picks | Straight up record under each team name on the pick card (item 41) | S | Shared, 62 | `c849bf5` |
| 1.38.5 | Nov 6, 12:40 PM | Commish, Rules | The new Robo-Sharp is permanent: the FPI-only switch, Save inputs, and the old vs new tables are gone from the app. Commish Robo-Sharp keeps the band counts and model scoreboard. Rules and its talk line show only the new model | M | 80 | `69709cd` |
| 1.38.4 | Nov 6, 12:26 PM | Commish | Decluttered: one-time and set-once tools (Robo-Sharp switch, Save inputs, old vs new, Fill game log, Fill lines, page visit settings, school letters, league name, manual backups) moved into a folded Setup and one-time tools section that Expand all skips; Automation drops its duplicate Open picks and Pull scores buttons. Nothing deleted | M | 74 | `e1eec2f` |
| 1.38.3 | Nov 6, 11:57 AM | Picks, Commish | Tighter Robo-Sharp bands (Coin flip under 0.5 points of edge, Slight lean to 1.25, Leans to 2, Heavy lean 2 and up); band count per week in the Commish Robo-Sharp check | S | 8 | `8534869` |
| 1.38.2 | Nov 6, 11:48 AM | Picks, Rules | Robo-Sharp confidence bands on each game: Coin flip, Slight lean, Leans, Heavy lean, from its cover chance; Rules explain them; the no-driver label is now Ratings split, market flat | S | 21 | `4165c75` |
| 1.38.1 | Nov 6, 11:42 AM | Picks | Robo leans line names what drove the pick (ratings and market agree, market call, ratings call, or coin flip) instead of a bare ratings count | S | 22 | `0655675` |
| 1.38 | Nov 6, 11:31 AM | Picks, Rules, Commish, Automation | New Robo-Sharp behind a switch (item 47): blends SP+, FPI, and VSiN with the betting market up to the lock, key numbers, field goal and Survivor where all ratings agree; inputs saved on the week while open and frozen at the lock; Robo leans line, flip tag, and Robo flip alert on Picks; new Rules text; Commish Robo-Sharp check with old vs new by week, Save inputs for Weeks 9 and 10, and a model scoreboard | M | 270 | `77ef296` |
| 1.37.2 | Nov 6, 10:48 AM | Teams | Record vs ranked teams uses today's SP+ top 5, top 15, and top 25 instead of the AP poll | S | 15 | `464e1f7` |
| 1.37.1 | Nov 6, 10:42 AM | Teams | Record vs ranked teams now uses today's AP poll, split into top 5, top 15, and top 25, on the team card and in Matchup; rank at kickoff and its game log refill removed | S | 27 | `5d85d7e` |
| 1.37 | Nov 6, 10:18 AM | Teams, Picks, Automation | Matchup view on Teams (item 39): any two teams, home field toggle, SP+, FPI, and VSiN projected spreads with VSiN home field values, betting line and edge flags, side by side stats, SP+ rank by week; a Matchup link on every Picks and preview game; the game log saves ranks at kickoff with a one time refill. What you need shows your place and the gap to 1st, 2nd, and 3rd (item 46) | M | 166 | `afc2a32` |
| 1.36.4 | Nov 6, 8:32 AM | All tabs, Commish | Wording cleanup: player becomes picker in messages and the public log (old log rows renamed too); removed leftover messages and dead code from the Claude artifact days | S | 44 | `e14ccf9` |
| 1.36.3 | Nov 6, 8:15 AM | Rules, Army-Navy | Fix: the Rules page showed the Iron Man icon as raw code text; removed unused styles from the old Army-Navy layout; changelog times for 1.36.0 to 1.36.2 corrected to git | S | 7 | `c5dbf71` |
| 1.36.2 | Nov 6, 8:04 AM | Army-Navy | Entry cards centered; prototype marked complete | S | 4 | `75d3967` |
| 1.36.1 | Nov 6, 8:00 AM | Army-Navy | Patriotic redesign: flag hero, new header order, halftime then final entry cards, Go Army and Go Navy, Salute to Service, Traditions. Bowl Blitz prototype marked done | M | 77 | `384a4a9` |
| 1.36.0 | Nov 6, 7:40 AM | Pickers | Class badges: Redshirt Class of 2026 or Class of 20XX under each profile name, plus a Classes section listing every class (item 33, part) | S | 51 | `90c07fa` |
| 1.35.4 | Nov 6, 6:55 AM | Bowl Blitz | Tab renamed from Bowl Season; each bowl gets an emoji and its own name color, readable in light and dark (items 37, 38) | S | 39 | `e1fb5bb` |
| 1.35.3 | Nov 6, 6:51 AM | Commish | Fix: Start over's first tap armed the button only until the next Commish redraw (every 30 seconds), so a slow second tap re-armed instead of wiping. The arm now lives in state for 30 seconds | S | 9 | `2e0817c` |
| 1.35.2 | Nov 6, 6:48 AM | Rules, Picks, Commish | Consistency pass: lock says most weeks Saturday 10:15 (Conference Champion Week Friday), a Survivor run is shared by everyone alive at its end, the Survivor pick box says once a run, the Remove note says removed pickers grey out with no points | S | 10 | `08335b0` |
| 1.35.1 | Nov 6, 6:41 AM | Commish | Start over on a removed picker (two taps): deletes picks, pick history, and engagement, clears the profile, signs them out, keeps phone and PIN so the walk-on runs again. Remove note now says Remove keeps data | S | 21 | `9a3db45` |
| 1.35 | Nov 6, 6:37 AM | Army-Navy, Picks, Bowl Season | Commissioner-only Army-Navy prototype tab (final and halftime entry, checks, Before lock / Halftime / Final preview); red action dot on Picks until your sheet is saved; white "You have picked N of 10 bowls" toast | M | 137 | `f20ed86` |
| 1.34 | Nov 6, 6:19 AM | Bowl Season | Commissioner-only prototype tab: Bowl challenge with 35 sample bowls, pick 10, field goal, tiebreaker bowl, and a Before lock / After lock / Final preview; Army-Navy placeholder | M | 145 | `0e60275` |
| 1.33.1 | Nov 6, 6:27 AM | Sign in, Picks | Pick my own look is a full size gold button; the recap banner waits until a rookie's first save; late joiners get a Survivor bench card that explains the rules and why they sit the run out, with no pick box | S | 22 | `eb6d191` |
| 1.33 | Nov 5, 11:26 PM | Sign in, Picks, Commish | First login walk-on: Welcome card, jersey with a random look and Shuffle (name only required, PIN change moved to Profile), three swipe rules cards with Skip, rookie step list on Picks until the first save, You're on the roster flash with Redshirt Class of 2026, First login funnel in Engagement (item 36) | M | 164 | `b68172e` |
| 1.32.1 | Nov 5, 9:04 PM | Profile | Emoji quick row shuffles on each page load (item 32) | S | 15 | `e68d80f` |
| 1.32 | Nov 4, 9:24 PM | Standings | Season table lists only pickers with at least one game picked, including 0-0; new Pct column; tap Pts or Pct to sort, # stays the real rank | M | 54 | `354fb0e` |
| 1.31 | Nov 4, 7:49 PM | Commish, Picks | League members table with chips, search, open rows, and Add picker on top; Save button turns red on a change and green once saved | M | 120 | `4a4ad3e` |
| 1.30.1 | Nov 4, 6:36 PM | All tabs | Around the league tiles on every tab but Commish, with a Picks tile, new Playoffs line, and necktie on Profile | S | 40 | `6357b70` |
| 1.30 | Nov 4, 5:38 PM | Picks | Around the league: 8 turf green tiles at the bottom of Picks that link to the other tabs | S | 41 | `f9b40f4` |
| 1.29.1 | Nov 4, 11:37 a.m. | Rules | Contests still to come section; payouts at 13 weekly prizes, Army-Navy 1%, and 4 Survivor runs at 3.75%; calculator updated | M | 75 | `b4343cd` |
| 1.29 | Nov 4, 8:43 a.m. | Playoffs | Bracket renamed Playoffs and opened to every login as a for fun illustration; team swaps on each device | M | 80 | `c9643b6` |
| 1.28 | Nov 4, 8:21 a.m. | Bracket | CFP bracket prototype, commissioner only: field from current CFP rankings, tap to advance, picks saved per device | M | 140 | `efa83df` |
| 1.27.9 | Nov 4, 8:11 a.m. | Rules | Removed Upkeep from the payouts calculator; the whole pot pays out | S | 6 | `2fa0fe2` |
| 1.27.8 | Nov 3, 12:33 p.m. | Picks | Line moved tags compare to the first preview line, not the last | S | 9 | `ffa7494` |
| 1.27.7 | Nov 3, 12:18 p.m. | Commish | Engagement view: last seen, sheet time, Recap reads, days, and tabs, commissioner only | M | Shared, 431 | `3e6c438` |
| 1.27.6 | Nov 3, 12:18 p.m. | Stats | Iron Man status, full season accomplishment, and Rules text | M | Shared, 431 | `3e6c438` |
| 1.27.5 | Nov 3, 12:18 p.m. | Recap | Your week: record, best pick, worst beat, and rank move at the top of the Recap | M | Shared, 431 | `3e6c438` |
| 1.27.4 | Nov 3, 12:18 p.m. | Picks | Weekly rival on Picks, the Recap, and Head to head, plus the live What you need line | M | Shared, 431 | `3e6c438` |
| 1.27.3 | Nov 3, 12:18 p.m. | Automation | Page visits can run overdue scores and the Wednesday open, behind a switch that starts off, with a gap, a daily cap, and a stop on 403 or 429 | M | Shared, 431 | `3e6c438` |
| 1.27.2 | Nov 3, 12:18 p.m. | Picks | Line moved tags while picks are open | S | Shared, 431 | `3e6c438` |
| 1.27.1 | Nov 3, 12:18 p.m. | Commish | Job messages: past tense with the week named, Nothing to do for idle runs, partial rankings results, Fill lines retry, true schedule wording, and a 12 hour stale flag | M | Shared, 431 | `3e6c438` |
| 1.27 | Nov 3, 12:18 p.m. | Picks | No Survivor chip for pickers who are out | S | Shared, 431 | `3e6c438` |
| 1.26.3 | Nov 2, 8:39 p.m. | Survivor | Late pickers who miss the first week show as out, with no resurrection; no missing-pick warning once out | S | 37 | `923072b` |
| 1.26.2 | Nov 2, 8:04 p.m. | Standings | Removed the Referee Report; the Recap replaces it | S | 26 | `9652562` |
| 1.26.1 | Nov 2, 8:00 p.m. | Picks | Commissioner sees the picker preview above his draft; clearer Build preview message | S | 16 | `86548b8` |
| 1.26 | Nov 2, 7:51 p.m. | Picks | Picks are live alert: flash and card once a week, skipped if your sheet is in | S | Shared, 289 | `d83b582` |
| 1.25 | Nov 2, 7:51 p.m. | Picks | Preview slate: likely games and current lines with no picks allowed, Monday through the open | M | Shared, 289 | `d83b582` |
| 1.24 | Nov 2, 7:51 p.m. | Automation | Refresh lines button; lines refresh when picks open and are final after that; Build preview and Open picks buttons in Automation | M | Shared, 289 | `d83b582` |
| 1.23 | Nov 2, 7:23 p.m. | Rules | Conference Champion Week: separate career stat and clearer Rules; points still count for the season | S | 24 | `d18f67d` |
| 1.22.1 | Nov 2, 7:13 p.m. | Commish | Removed the temporary Preview result animations section | S | 21 | `bb306a2` |
| 1.22 | Nov 2, 7:10 p.m. | Commish | Removed the sample data preview; added Preview result animations | S | 35 | `f4e2a28` |
| 1.21 | Nov 2, 6:55 p.m. | Pickers | Sample data preview for the commissioner | S | Shared, 135 | `aab0c2b` |
| 1.20 | Nov 2, 6:55 p.m. | Pickers | Personal insights: teams that hurt or helped, splits, streaks, bad beats | M | Shared, 135 | `aab0c2b` |
| 1.20 | Nov 2, 6:55 p.m. | Pickers | Career wins with Co-Champion credits | S | Shared, 135 | `aab0c2b` |
| 1.20 | Nov 2, 6:55 p.m. | Pickers | Past picks by week: results, margins, rank, tiebreaker, Survivor | M | Shared, 135 | `aab0c2b` |
| 1.20 | Nov 2, 6:55 p.m. | Standings | Beat the close table, with Robo-Sharp unranked | S | Shared, 135 | `aab0c2b` |
| 1.20 | Nov 2, 6:55 p.m. | League | Closing lines sent to the page for Beat the close | S | 29 | `7dc62ed` |
| 1.19.1 | Nov 2, 6:48 p.m. | Rules | Payouts marked hypothetical: 2026 is a free test season, payouts start in 2027 | S | 16 | `dee07e2` |
| 1.19 | Nov 2, 5:40 p.m. | Rules | Payouts section on the Rules page with pot shares and a what would I win calculator | M | 81 | `8e6a480` |
| 1.18 | Nov 2, 5:38 p.m. | Survivor | Resurrection: if everyone left goes out in one week, all play one more week | M | 76 | `6a9ca5f` |
| 1.17 | Nov 2, 5:36 p.m. | Survivor | Survivor ends after the Saturday Nov 28 week; everyone still alive shares the title | S | 45 | `b7ab293` |
| 1.16.1 | Nov 2, 5:30 p.m. | Recap | Centered the recap banner | S | 2 | `a59f0b2` |
| 1.16 | Nov 2, 5:02 p.m. | Recap | Recap tab with fun facts from each final week, plus a banner on Picks | M | 167 | `dcf35b7` |
| 1.15 | Nov 2, 4:59 p.m. | Picks | Result reveal: a card and flash the first time you see a game go final | M | 64 | `c92f86c` |
| 1.14 | Nov 2, 4:57 p.m. | Picks | Cover badges read from your side, green for your pick and red for the team beating it | S | 11 | `75376a7` |
| 1.13.1 | Nov 2, 9:09 a.m. | Automation | Slate build reads the week and season from the games when ESPN leaves them off | S | 24 | `633029f` |
| 1.13 | Nov 2, 8:58 a.m. | Automation | Update ratings button pulls SP+ from ESPN and VSiN from its weekly article, with checks before saving | M | 250 | `b0b4304` |
| 1.12.2 | Nov 2, 8:40 a.m. | Commish | Ratings-only paste merges SP+ or VSiN without touching polls or snapshots | S | 28 | `3b643a6` |
| 1.12.1 | Oct 31, 1:22 p.m. | Picks | Cover tiers read quarter and clock from ESPN's status text when the fields are missing | S | 17 | `db44829` |
| 1.12 | Oct 31, 1:13 p.m. | Picks | Games sort by kickoff after the lock, better AP game first at the same kickoff | S | Shared, 160 | `3ba36bb` |
| 1.12 | Oct 31, 1:13 p.m. | Picks | Robo-Sharp shows in the pick columns after the lock; model line hides | S | Shared, 160 | `3ba36bb` |
| 1.12 | Oct 31, 1:13 p.m. | Picks | Live cover tiers with percent and color | M | Shared, 160 | `3ba36bb` |
| 1.12 | Oct 31, 1:13 p.m. | Picks | Quarter and clock on live games, plus a Scores updated time | S | Shared, 160 | `3ba36bb` |
| 1.12 | Oct 31, 1:13 p.m. | Commish | Sections fold, with Expand all and Collapse all | S | Shared, 160 | `3ba36bb` |
| 1.12 | Oct 31, 1:13 p.m. | League | No test weeks: Week 9 is the first scored week, next is Week 10 | S | Shared, 160 | `3ba36bb` |
| 1.11 | Oct 31, 11:05 a.m. | Picks | Pickers show as two plain team columns; split bar gets a white divider | S | 18 | `be2153c`, `14ef8cc` |
| 1.10.2 | Oct 29, 5:28 p.m. | Automation | Benton's cron edit, after which the GitHub schedule started firing | S | 2 | `4c53d92` |
| 1.10.1 | Oct 29, 4:35 p.m. | Picks | Game cards a third shorter; sticky bar fits on one row | S | 27 | `35b42de`, `22625f9` |
| 1.10 | Oct 29, 3:44 p.m. | Profile | Auto, Light, and Dark choice | S | 19 | `22ac064` |
| 1.9.2 | Oct 29, 3:16 p.m. | Look | Centered header, tabs, and Survivor summary; stronger title | S | 11 | `d38d482` |
| 1.9.1 | Oct 29, 2:57 p.m. | League | Flag pick renamed field goal; Me tab renamed Profile | M | 74 | `1420d77` |
| 1.9 | Oct 29, 2:43 p.m. | Commish | Each picker's sheet status in League members | M | 54 | `ee19456` |
| 1.8 | Oct 29, 1:43 p.m. | Teams | Reorganized into Polls, Power, and ATS; added the r/CFB poll | L | 500 | `5404e5a`, `878b24d` |
| 1.7.1 | Oct 29, 1:11 p.m. | Automation | GitHub schedule runs twice an hour | S | 21 | `37d3d77` |
| 1.7 | Oct 29, 12:21 p.m. | Teams | Stats view from a team game log; old lines filled from ESPN's odds feed | L | 392 | `ff0d41f`, `7cd91ab` |
| 1.6 | Oct 29, 11:53 a.m. | Commish | Commissioner's nickname in League members | S | 33 | `22722b9` |
| 1.5 | Oct 29, 10:44 a.m. | Picks | Color-coded game slots; tiebreaker game and Survivor set apart | S | 26 | `a457d3e` |
| 1.4 | Oct 29, 10:36 a.m. | Look | UX pass from an outside review | L | 311 | `088ea95` |
| 1.3 | Oct 29, 10:23 a.m. | League | Robo-Sharp became a full entry that cannot win; new names hidden in the log | M | 64 | `2430e5e`, `57e0b42` |
| 1.2 | Oct 29, 9:48 a.m. | Commish | Lock picks early and unlock | M | 67 | `41ff189` |
| 1.1 | Oct 29, 9:43 a.m. | Automation | Weekly jobs with manual fallbacks and failure flags | L | 1,106 | `57c45b0` |
| 1.0 | Oct 29, 9:00 a.m. | League | First site on Vercel: logins, picks with a server lock, standings, commissioner tools | L | 2,072 | `2f74435` |

## Notes and planning (no app change)

| Date | Change | Commit |
|---|---|---|
| Nov 18 | README: preview and ratings jobs, conference standings, late game ATS catch up, moved kickoffs, current Robo-Sharp | `a708633` |
| Nov 17 | Tracker: item 64 set to copy ESPN's standings view (columns, order, no tiebreakers, no SP+ or ATS columns) | `86e2342` |
| Nov 17 | Tracker: item 64, conference standings view in Teams | `b2494a3` |
| Nov 11 | Tracker: dopamine review items 49 to 60 (sealed sheet reveal, field goal moment, the belt, near miss line, rank arrows, Humans vs Robo-Sharp, Awards Night, hot hand, week phase card, Ring of Honor, Letterman years, Report to camp); item 44 kept for 2027; Roadmap section with build order | `55b2416` |
| Nov 6 | Tracker: item 47, smarter Robo-Sharp (freeze its sheet, market signal, three model consensus, agreement gate, cover chance, key numbers, model scoreboard, plain Rules text); absorbs item 28 | `c10e522` |
| Nov 6 | Tracker: item 42 settled (late joiner weeks count toward 5; a tie for lowest drops the week that helps most); items 24 to 27 absorbed into the Matchup view | Shared with 1.37 |
| Nov 6 | Tracker: items 39 to 46 from the review of another pick em app (matchup preview absorbs 24 to 27, drop worst week tested in 2026, segments replace the fresh start); rule change posts move to the GroupMe plan | `4984cdb` |
| Nov 4 | Item 32 added to the tracker: shuffle the emoji quick row | `7f53972` |
| Nov 4 | Army-Navy contest added to the tracker; payouts planned at 13 weekly prizes and 14 weeks in all | `504ea5e` |
| Nov 4 | Survivor plan: second run moves to Nov 21 through Conference Champion Week; 4 runs in 2027 | `99bfc75` |
| Nov 4 | Tracker cleanup: checks cleared, ideas 24 to 30 added, Survivor stays ATS, upkeep thrown out | `c512e73` |
| Nov 2 | Idea tracker created, then built out with timing and the Rules page rule | `86e8325` through `85522d0` |
| Oct 31 | NFL plan recorded; Open items heading restored | `9d583f4`, `4dd2e20` |
| Oct 29 | Working schedule noted; Claude kept out of the workflow file | `d7ac7fe` |
| Oct 29 | Note that the old-line fill worked live | `03373ff` |

## Before the repo

Oct 28 to 29: Tator's Picks began as a Claude artifact page, with a separate demo. It has no git history. The artifacts are retired.
