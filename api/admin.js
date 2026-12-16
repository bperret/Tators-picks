// Commissioner actions. Every change is written to the public log.
import bcrypt from "bcryptjs";
import { q, one, addLog, setKv, getKv } from "../lib/db.js";
import { parseRedditText } from "../lib/polls.js";
import { readBody, send, fail, currentPlayer, digits, newPin, newId } from "../lib/http.js";
import { getConfig, validateWeek, effectiveStatus, getWeek, putWeek, saveDraft, snapshotRankings, checkSheet, saveNote, CONTEST_TABLES } from "../lib/league.js";
import { runJob, dismissFlag, clearLiveFlags, liveCfg, LIVE_LIMITS, JOB_NAMES, testBackups, pollCheck, withJobLock } from "../lib/auto.js";
import { captureRobo } from "../lib/robo.js";
import { AW_LIST, AW_TB_MAX, awardCfg, awardLock, saveAwardChamps } from "../lib/awards.js";
import { BK_GAMES, BK_TB_MAX, bracketCfg, saveBracketChamps } from "../lib/bracket.js";
import { anCfg, saveAnChamps } from "../lib/armynavy.js";
import { bowlCfg, saveBowlChamps } from "../lib/bowls.js";

const BY = "Commissioner";

const ctTime = (t) => new Date(t).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " CT";
// The log is public, so it shows a display name the player chose, never the commissioner's own label.
const label = (p) => (p.setup_done && p.name ? p.name : "a new entry who has not logged in yet");

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return fail(res, 405, "Use POST.");
    const me = await currentPlayer(req);
    if (!me) return fail(res, 401, "Log in first.");
    if (!me.is_commish) return fail(res, 403, "Only the commissioner can do that.");
    const b = await readBody(req);
    // Item 63: actions that write a week, the config, or the automation status wait for any running job.
    if (LOCKED.has(b.action)) {
      const r = await withJobLock(() => act(res, me, b));
      if (r.busy) return fail(res, 409, "Automation is running right now. Nothing was saved. Try again in a minute.");
      return r.value;
    }
    return await act(res, me, b);
  } catch (e) {
    console.error(e);
    fail(res, 500, e.message || "Server error");
  }
}

const LOCKED = new Set(["importWeek", "setStatus", "lockNow", "unlock", "swap", "scores", "robo", "dismissFlag", "autoSettings", "config", "importRankings", "importRedditPoll"]);

async function act(res, me, b) {
    switch (b.action) {
      case "addPlayer": {
        const phone = digits(b.phone);
        if (phone.length !== 10) return fail(res, 400, "Enter a 10 digit cell number.");
        if (await one("select id from players where phone = $1", [phone])) return fail(res, 409, "That number is already in the league.");
        const pin = newPin();
        const invited = String(b.name || "").trim().slice(0, 24);
        await q("insert into players (id, phone, pin_hash, invited) values ($1, $2, $3, $4)", [newId(), phone, await bcrypt.hash(pin, 10), invited]);
        const n = (await one("select count(*)::int as n from players")).n - 1; // the commissioner is not counted
        await addLog(BY, "Added a picker", `Entry #${n}. The name stays private until they set up a profile.`);
        return send(res, 200, { ok: true, pin, phone });
      }
      case "resetPin": {
        const p = await one("select * from players where id = $1", [b.id]);
        if (!p) return fail(res, 404, "Picker not found.");
        const pin = newPin();
        // Raising session_v signs the player out everywhere.
        await q("update players set pin_hash = $2, session_v = session_v + 1, fail_count = 0, locked_until = null where id = $1", [p.id, await bcrypt.hash(pin, 10)]);
        await addLog(BY, "Reset a PIN", label(p));
        return send(res, 200, { ok: true, pin, phone: p.phone, self: p.id === me.id });
      }
      case "setRemoved": {
        const p = await one("select * from players where id = $1", [b.id]);
        if (!p) return fail(res, 404, "Picker not found.");
        if (p.is_commish) return fail(res, 400, "The commissioner cannot be removed.");
        await q("update players set removed = $2 where id = $1", [p.id, !!b.removed]);
        await addLog(BY, b.removed ? "Removed a picker" : "Restored a picker", label(p));
        return send(res, 200, { ok: true });
      }
      // Start over: a removed picker becomes a brand new entry with the same phone and PIN.
      // Deletes their picks, pick history, and engagement, clears the profile, and signs them out.
      case "startOver": {
        const p = await one("select * from players where id = $1", [b.id]);
        if (!p) return fail(res, 404, "Picker not found.");
        if (p.is_commish) return fail(res, 400, "The commissioner cannot be started over.");
        if (!p.removed) return fail(res, 400, "Remove the picker first, then Start over.");
        const who = label(p);
        await q("delete from picks where player_id = $1", [p.id]);
        await q("delete from pick_history where player_id = $1", [p.id]);
        for (const t of CONTEST_TABLES) await q(`delete from ${t} where player_id = $1`, [p.id]); // contest entries carry the class badge too
        await q("delete from engage where player_id = $1", [p.id]);
        await q("update players set name = '', emoji = '', c1 = '', c2 = '', setup_done = false, removed = false, session_v = session_v + 1, fail_count = 0, locked_until = null, lockouts = 0 where id = $1", [p.id]);
        await addLog(BY, "Started a picker over", who);
        return send(res, 200, { ok: true });
      }
      case "importWeek": {
        const w = b.week;
        const errs = validateWeek(w);
        if (errs.length) return fail(res, 400, errs.slice(0, 5).join(" "));
        try {
          await saveDraft(w);
        } catch (e) {
          if (e.code === 409) return fail(res, 409, e.message);
          throw e;
        }
        await addLog(BY, "Loaded a slate", `Week ${w.week}: ${w.games.length} games`);
        return send(res, 200, { ok: true });
      }
      case "setStatus": {
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        const to = b.status;
        const cur = effectiveStatus(w);
        const allowed = { draft: ["open"], open: ["draft"], locked: ["final"], final: ["locked"] };
        if (!(allowed[cur] || []).includes(to)) return fail(res, 409, `A ${cur} week cannot move to ${to}.`);
        w.status = to === "locked" ? "open" : to; // past the deadline, "open" reads as locked
        // When the commissioner undoes a step, automation leaves that step to him for this week.
        if (to === "draft") w.holdOpen = true;
        if (to === "locked") w.holdFinal = true;
        await putWeek(w);
        if (to === "final") await snapshotRankings(w.id);
        const words = { open: "Opened picks", draft: "Moved the week back to draft", final: "Marked week final", locked: "Reopened scoring" };
        await addLog(BY, words[to], `Week ${w.week}`);
        return send(res, 200, { ok: true });
      }
      case "lockNow": {
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        if (effectiveStatus(w) !== "open") return fail(res, 409, "Only a week with picks open can be locked.");
        const now = new Date();
        if (!w.origDeadline) w.origDeadline = w.deadline;
        const was = w.deadline;
        w.deadline = now.toISOString();
        w.lockEvents = [...(w.lockEvents || []), { at: w.deadline, action: "lock", was }];
        await putWeek(w);
        await addLog(BY, "Locked picks early", `Week ${w.week} locked ${ctTime(now)}. The deadline was ${ctTime(was)}. Everyone's picks now show.`);
        return send(res, 200, { ok: true });
      }
      case "unlock": {
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        if (effectiveStatus(w) !== "locked") return fail(res, 409, w.status === "final" ? "Reopen scoring first, then unlock." : "Only a locked week can be unlocked.");
        const until = Date.parse(b.until);
        if (!Number.isFinite(until) || until <= Date.now() + 60e3) return fail(res, 400, "Choose a new deadline at least a minute from now.");
        if (until > Date.now() + 14 * 86400e3) return fail(res, 400, "Choose a new deadline within two weeks.");
        const was = w.deadline;
        if (!w.origDeadline) w.origDeadline = was; // the slate's Saturday stays tied to the first deadline
        w.deadline = new Date(until).toISOString();
        w.lockEvents = [...(w.lockEvents || []), { at: new Date().toISOString(), action: "unlock", until: w.deadline }];
        await putWeek(w);
        await addLog(BY, "Unlocked picks", `Week ${w.week} reopened ${ctTime(new Date())}. New deadline ${ctTime(w.deadline)}. Picks were showing from ${ctTime(was)} and are hidden again until the new deadline.`);
        return send(res, 200, { ok: true });
      }
      // Enter or replace a picker's sheet for them (Nov 21, Benton). Works while picks are open and after the lock,
      // never on a final week. Same checks as a picker's own save. The public log names the picker and says
      // whether it came in after the lock, and the pick history keeps the same mark.
      case "enterSheet": {
        const p = await one("select * from players where id = $1", [b.id]);
        if (!p) return fail(res, 404, "Picker not found.");
        if (p.removed) return fail(res, 409, "Restore this picker first.");
        if (p.is_commish) return fail(res, 400, "Save your own sheet on Picks.");
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        const st = effectiveStatus(w);
        if (st === "final") return fail(res, 409, "This week is final. Reopen scoring first.");
        if (st !== "open" && st !== "locked") return fail(res, 409, "Picks are not open for this week yet.");
        const chk = await checkSheet(w, b, p.id, await getConfig());
        if (chk.error) return fail(res, chk.status, chk.error);
        const late = Date.now() >= Date.parse(w.deadline);
        const data = { ...chk.data, by: "commish", entered: new Date().toISOString(), ...(late ? { late: true } : {}) };
        const prev = await one("select data from picks where player_id = $1 and week_id = $2", [p.id, w.id]);
        const abbr = (t) => (b.abbr && typeof b.abbr[t] === "string" ? b.abbr[t].slice(0, 6) : t);
        const note = `Entered by the commissioner${late ? " after the lock" : ""}: ` + saveNote(prev && prev.data, data, w, abbr);
        await q(
          `insert into picks (player_id, week_id, data, updated_at) values ($1, $2, $3::jsonb, now())
           on conflict (player_id, week_id) do update set data = excluded.data, updated_at = now()`,
          [p.id, w.id, JSON.stringify(data)]
        );
        await q("insert into pick_history (player_id, week_id, note) values ($1, $2, $3)", [p.id, w.id, note]);
        const n = Object.keys(data.sel).length;
        await addLog(BY, late ? "Entered a late sheet" : "Entered a sheet", `Week ${w.week}: ${prev ? "replaced" : "entered"} the sheet for ${label(p)} (${n} pick${n === 1 ? "" : "s"}${data.lock ? ", field goal" : ""}${data.tb != null ? ", tiebreaker" : ""}${data.surv ? ", survivor" : ""})${late ? ` at ${ctTime(new Date())}, after the lock` : ""}.`);
        return send(res, 200, { ok: true, note, late });
      }
      case "swap": {
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        if (effectiveStatus(w) !== "draft") return fail(res, 409, "Swaps are allowed only before picks open.");
        const oldG = w.games.find((g) => g.id === b.outId);
        const newG = (w.pool || []).find((g) => g.id === b.inId);
        if (!oldG || !newG) return fail(res, 400, "Choose a game to replace and a replacement.");
        w.games = w.games.map((g) => (g.id === b.outId ? { ...newG, slot: oldG.slot, swap: true } : g));
        w.swaps = [...(w.swaps || []), { out: `${oldG.away} at ${oldG.home}`, in: `${newG.away} at ${newG.home}`, at: new Date().toISOString() }];
        await putWeek(w);
        await addLog(BY, "Swapped a game", `Week ${w.week}: ${oldG.away} at ${oldG.home} replaced by ${newG.away} at ${newG.home}`);
        return send(res, 200, { ok: true });
      }
      case "scores": {
        const w = await getWeek(b.weekId);
        if (!w) return fail(res, 404, "Week not found.");
        const results = { ...(w.results || {}) };
        const parts = [];
        for (const [gid, r] of Object.entries(b.results || {})) {
          const g = w.games.find((x) => x.id === gid);
          if (!g) continue;
          if (r.auto) {
            // Hand the game back to automation. It keeps the current score until ESPN updates it.
            if (results[gid] && results[gid].src === "manual") { results[gid] = { ...results[gid], src: "auto" }; parts.push(`${g.away} at ${g.home} back to ESPN`); }
            continue;
          }
          if (r.void) { results[gid] = { away: 0, home: 0, final: false, void: true, src: "manual" }; parts.push(`${g.away} at ${g.home} void`); continue; }
          const a = Number(r.away), h = Number(r.home);
          if (!Number.isInteger(a) || !Number.isInteger(h) || a < 0 || h < 0) continue;
          const old = results[gid];
          if (old && old.src !== "manual" && old.away === a && old.home === h && !!old.final === !!r.final && !old.void) continue; // unchanged ESPN score
          results[gid] = { away: a, home: h, final: !!r.final, void: false, src: "manual" };
          parts.push(`${g.away} ${a}, ${g.home} ${h}${r.final ? " final" : ""}`);
        }
        w.results = results;
        await putWeek(w);
        if (!parts.length) return send(res, 200, { ok: true });
        await addLog(BY, "Edited scores", `Week ${w.week}: ${parts.join("; ")}`);
        return send(res, 200, { ok: true });
      }
      case "runJob": {
        if (!JOB_NAMES.includes(b.job)) return fail(res, 400, "Unknown job.");
        const out = await runJob(b.job, { by: BY, force: !!b.force });
        return send(res, 200, { ok: true, ...out });
      }
      case "pollCheck": {
        return send(res, 200, { ok: true, ...(await pollCheck()) });
      }
      case "testBackups": {
        return send(res, 200, { ok: true, ...(await testBackups()) });
      }
      case "dismissFlag": {
        await dismissFlag(String(b.key || ""));
        return send(res, 200, { ok: true });
      }
      case "autoSettings": {
        const cfg = await getConfig();
        const parts = [];
        if (typeof b.autoOpen === "boolean" && b.autoOpen !== cfg.autoOpen) { cfg.autoOpen = b.autoOpen; parts.push(b.autoOpen ? "Picks open by themselves Wednesday 6 p.m." : "Picks open only when the commissioner taps Open picks"); }
        if (typeof b.autoPaused === "boolean" && b.autoPaused !== cfg.autoPaused) { cfg.autoPaused = b.autoPaused; parts.push(b.autoPaused ? "Paused automation" : "Resumed automation"); }
        if (b.live && typeof b.live === "object") {
          const was = liveCfg(cfg), next = { ...was };
          if (typeof b.live.on === "boolean") next.on = b.live.on;
          if (b.live.gap !== undefined) {
            const g = Number(b.live.gap);
            if (!Number.isInteger(g) || g < LIVE_LIMITS.gapMin || g > LIVE_LIMITS.gapMax) return fail(res, 400, `The gap must be ${LIVE_LIMITS.gapMin} to ${LIVE_LIMITS.gapMax} minutes.`);
            next.gap = g;
          }
          if (b.live.cap !== undefined) {
            const c = Number(b.live.cap);
            if (!Number.isInteger(c) || c < 1 || c > LIVE_LIMITS.capMax) return fail(res, 400, `The daily cap must be 1 to ${LIVE_LIMITS.capMax}.`);
            next.cap = c;
          }
          if (next.on !== was.on) parts.push(next.on ? "Page visits can run overdue scores and the open" : "Page visits no longer run jobs");
          if (next.gap !== was.gap || next.cap !== was.cap) parts.push(`Page visit runs: every ${next.gap} minutes, ${next.cap} a day at most`);
          cfg.liveRun = next;
          if (next.on && !was.on) await clearLiveFlags();
        }
        if (!parts.length) return send(res, 200, { ok: true });
        await setKv("config", cfg);
        await addLog(BY, "Changed automation", parts.join(". "));
        return send(res, 200, { ok: true });
      }
      case "robo": {
        const cfg = await getConfig();
        if (b.backfill) {
          // Weeks with no Computer inputs get them now. An open week uses today's market lines and ratings.
          // A locked or final week uses the line saved last before each kickoff (the close) and the ratings
          // saved with that week if they hold SP+ or VSiN, else today's. Both are after the fact, and the note says so.
          const now = Date.now();
          const R = (await getKv("rankings", null)) || {};
          const ats = await getKv("atsAuto", { lines: {} });
          const tg = (await getKv("teamGames", null)) || { games: {} };
          const close = (id) => (ats.lines && ats.lines[id] != null ? ats.lines[id] : tg.games && tg.games[id] ? tg.games[id].l : null);
          const done = [];
          for (const r of await q("select id, data from weeks order by id")) {
            const w = r.data;
            if (w.robo && w.robo.last) continue;
            const st = effectiveStatus(w, now);
            if (st === "draft") continue;
            const day = new Date(now).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" });
            if (st === "open" && now < Date.parse(w.deadline)) {
              captureRobo(w, R.power, (id) => ats.lines && ats.lines[id], now, `Saved ${day}, after picks opened, so there is no opening lean to compare.`);
            } else {
              const snap = await one("select data from snapshots where week_id = $1", [w.id]);
              const sp = snap && snap.data && snap.data.power;
              const useSnap = sp && ((sp.sp && sp.sp.teams && sp.sp.teams.length) || (sp.vsin && sp.vsin.teams && sp.vsin.teams.length));
              captureRobo(w, useSnap ? sp : R.power, close, now, `Filled ${day}, after the fact: closing lines and ${useSnap ? "the ratings saved with this week" : `ratings as of ${day}`}.`);
            }
            await putWeek(w);
            done.push(w.week);
          }
          if (done.length) await addLog(BY, "Updated the Computer", `Saved its inputs for Week ${done.join(", ")}`);
          return send(res, 200, { ok: true, weeks: done });
        }
        return fail(res, 400, "Nothing to change.");
      }
      case "award": {
        // Award Watch (item 65): enter or clear a winner after the lock, or move the lock (no button; for a schedule change).
        const cfg = await awardCfg();
        if (b.lock) {
          if (!Number.isFinite(Date.parse(b.lock))) return fail(res, 400, "Give the lock as a date and time.");
          cfg.lock = new Date(b.lock).toISOString();
          await setKv("awards", cfg);
          await addLog(BY, "Moved the Award Watch lock", cfg.lock);
          return send(res, 200, { ok: true });
        }
        if ("tb" in b) {
          // The tiebreaker answer: the Heisman winner's total points, entered after the lock.
          if (Date.now() < Date.parse(awardLock(cfg))) return fail(res, 409, "The tiebreaker answer goes in after the lock.");
          const n = b.tb == null || b.tb === "" ? null : Number(b.tb);
          if (n != null && (!Number.isInteger(n) || n < 0 || n > AW_TB_MAX)) return fail(res, 400, `Give the Heisman points as a whole number from 0 to ${AW_TB_MAX}.`);
          if (n == null) delete cfg.tb; else cfg.tb = n;
          await saveAwardChamps(cfg);
          await setKv("awards", cfg);
          await addLog(BY, n == null ? "Cleared the Award Watch tiebreaker" : "Entered the Award Watch tiebreaker", n == null ? "" : `Heisman winner: ${n} points`);
          return send(res, 200, { ok: true });
        }
        const a = AW_LIST.find((x) => x.k === b.k);
        if (!a) return fail(res, 400, "Unknown award.");
        if (Date.now() < Date.parse(awardLock(cfg))) return fail(res, 409, "Winners go in after the lock.");
        const w = b.winner == null || b.winner === "" ? null : String(b.winner);
        if (w && !a.c.some((c) => c[0] === w)) return fail(res, 400, `${w} is not on the ${a.n} list.`);
        cfg.res = cfg.res || {};
        if (w) cfg.res[a.k] = w; else delete cfg.res[a.k];
        await saveAwardChamps(cfg);
        await setKv("awards", cfg);
        await addLog(BY, w ? "Entered an Award Watch winner" : "Cleared an Award Watch winner", w ? `${a.n}: ${w}` : a.n);
        return send(res, 200, { ok: true });
      }
      case "armynavy": {
        // Army-Navy (item 31): move the lock (no button); set the line and total for information (any time); after the
        // lock, enter or clear the halftime or final score as [army, navy]. Each change logs publicly.
        const kv = (await getKv("armynavy", null)) || {};
        const cfg = await anCfg();
        if (b.lock) {
          if (!Number.isFinite(Date.parse(b.lock))) return fail(res, 400, "Give the lock as a date and time.");
          kv.lock = new Date(b.lock).toISOString();
          await setKv("armynavy", kv);
          await addLog(BY, "Moved the Army-Navy lock", kv.lock);
          return send(res, 200, { ok: true });
        }
        if ("line" in b || "total" in b) {
          const num = (v, lo, hi) => (v === "" || v == null ? null : Number(v));
          const line = num(b.line), total = num(b.total);
          if ((line != null && (!Number.isFinite(line) || Math.abs(line) > 60)) || (total != null && (!Number.isFinite(total) || total < 0 || total > 150))) return fail(res, 400, "Give the line and total as numbers.");
          if ("line" in b) { if (line == null) delete kv.line; else kv.line = line; }
          if ("total" in b) { if (total == null) delete kv.total; else kv.total = total; }
          await setKv("armynavy", kv);
          await addLog(BY, "Set the Army-Navy line", `${kv.line == null ? "no line" : `Army ${kv.line > 0 ? "+" : ""}${kv.line}`}, total ${kv.total ?? "none"}`);
          return send(res, 200, { ok: true });
        }
        if (Date.now() < Date.parse(cfg.lock)) return fail(res, 409, "Scores go in after the lock.");
        const which = b.half !== undefined ? "half" : b.final !== undefined ? "final" : null;
        if (!which) return fail(res, 400, "Nothing to change.");
        const v = b[which];
        kv.res = { ...(kv.res || {}) };
        if (v == null || v === "") delete kv.res[which];
        else {
          const s = Array.isArray(v) ? v.map(Number) : [];
          if (s.length !== 2 || !s.every((n) => Number.isInteger(n) && n >= 0 && n <= 99)) return fail(res, 400, "Give the score as two whole numbers, Army first.");
          if (which === "final" && s[0] === s[1]) return fail(res, 400, "A final score cannot be a tie.");
          kv.res[which] = s;
        }
        const c2 = { ...cfg, res: kv.res, champs: kv.champs };
        await saveAnChamps(c2);
        kv.champs = c2.champs;
        await setKv("armynavy", kv);
        await addLog(BY, kv.res[which] ? `Entered the Army-Navy ${which === "half" ? "halftime" : "final"} score` : `Cleared the Army-Navy ${which === "half" ? "halftime" : "final"} score`, kv.res[which] ? `Army ${kv.res[which][0]}, Navy ${kv.res[which][1]}` : "");
        return send(res, 200, { ok: true });
      }
      case "bowls": {
        // Bowl Pick 'em (item 3): move the lock (no button); before the lock, change a bowl's line or total; after the lock,
        // enter a final score (a, h), void a bowl, or clear a result. A hand result is never overwritten by ESPN.
        // Each change recounts the champions and logs publicly.
        const kv = (await getKv("bowls", null)) || {};
        const cfg = await bowlCfg();
        if (b.lock) {
          if (!Number.isFinite(Date.parse(b.lock))) return fail(res, 400, "Give the lock as a date and time.");
          kv.lock = new Date(b.lock).toISOString();
          await setKv("bowls", kv);
          await addLog(BY, "Moved the Bowl Pick 'em lock", kv.lock);
          return send(res, 200, { ok: true });
        }
        const g = cfg.games.find((x) => x.id === b.g);
        if (!g) return fail(res, 400, "Unknown bowl.");
        if ("line" in b || "total" in b) {
          if (Date.now() >= Date.parse(cfg.lock)) return fail(res, 409, "Lines are final once Bowl Pick 'em locks.");
          const line = "line" in b ? Number(b.line) : g.line, total = "total" in b ? Number(b.total) : g.total;
          if (!Number.isFinite(line) || Math.abs(line) > 60 || Math.abs(line % 1) !== 0.5) return fail(res, 400, "Give the line as a half point, like -3.5.");
          if (!Number.isFinite(total) || total < 0 || total > 150) return fail(res, 400, "Give the total as a number.");
          kv.lines = { ...(kv.lines || {}), [g.id]: line };
          kv.totals = { ...(kv.totals || {}), [g.id]: total };
          await setKv("bowls", kv);
          const fav = line < 0 ? `${g.h} ${line}` : `${g.a} ${-line}`;
          await addLog(BY, "Changed a bowl line", `${g.name}: ${fav}, total ${total}`);
          return send(res, 200, { ok: true });
        }
        if (Date.now() < Date.parse(cfg.lock)) return fail(res, 409, "Results go in after Bowl Pick 'em locks.");
        kv.res = { ...(kv.res || {}) };
        let what;
        if (b.clear) { delete kv.res[g.id]; what = ["Cleared a bowl result", g.name]; }
        else if (b.void) { kv.res[g.id] = { void: true, src: "hand" }; what = ["Voided a bowl", `${g.name} scores for nobody`]; }
        else {
          const a = Number(b.a), h = Number(b.h);
          if (![a, h].every((n) => Number.isInteger(n) && n >= 0 && n <= 150)) return fail(res, 400, "Give both scores as whole numbers.");
          if (a === h) return fail(res, 400, "A final score cannot be a tie.");
          kv.res[g.id] = { a, h, src: "hand" };
          what = ["Entered a bowl final", `${g.name}: ${g.a} ${a}, ${g.h} ${h}`];
        }
        const c2 = { ...cfg, res: kv.res, champs: kv.champs, tbId: kv.tbId || cfg.tbId };
        await saveBowlChamps(c2);
        kv.champs = c2.champs;
        await setKv("bowls", kv);
        await addLog(BY, what[0], what[1]);
        return send(res, 200, { ok: true });
      }
      case "bracket": {
        // CFP bracket (item 2): move the lock (no button), or after the lock enter or clear a game's winner (by seed)
        // or the title game total. Each change recounts the champions and logs publicly.
        const cfg = await bracketCfg();
        const kv = (await getKv("bracket", null)) || {};
        const save = async () => { await setKv("bracket", { ...kv, res: cfg.res, tb: cfg.tb, champs: cfg.champs, lock: kv.lock }); };
        if (b.lock) {
          if (!Number.isFinite(Date.parse(b.lock))) return fail(res, 400, "Give the lock as a date and time.");
          kv.lock = new Date(b.lock).toISOString();
          await setKv("bracket", kv);
          await addLog(BY, "Moved the playoff bracket lock", kv.lock);
          return send(res, 200, { ok: true });
        }
        if (Date.now() < Date.parse(cfg.lock)) return fail(res, 409, "Results go in after the bracket locks.");
        if ("tb" in b) {
          const n = b.tb == null || b.tb === "" ? null : Number(b.tb);
          if (n != null && (!Number.isInteger(n) || n < 0 || n > BK_TB_MAX)) return fail(res, 400, `Give the title game total as a whole number from 0 to ${BK_TB_MAX}.`);
          if (n == null) delete cfg.tb; else cfg.tb = n;
          await saveBracketChamps(cfg);
          await save();
          await addLog(BY, n == null ? "Cleared the title game total" : "Entered the title game total", n == null ? "" : `${n} points`);
          return send(res, 200, { ok: true });
        }
        const g = BK_GAMES.find((x) => x.id === b.g);
        if (!g) return fail(res, 400, "Unknown playoff game.");
        cfg.res = { ...(cfg.res || {}) };
        const sideOf = (v) => (typeof v === "number" ? v : cfg.res[v] || null);
        const w = b.winner == null || b.winner === "" ? null : Number(b.winner);
        if (w != null && w !== sideOf(g.a) && w !== sideOf(g.b)) return fail(res, 400, "That team is not in this game.");
        if (w == null) delete cfg.res[g.id]; else cfg.res[g.id] = w;
        // A changed winner clears later results that no longer fit.
        for (const x of BK_GAMES) if (cfg.res[x.id] && ![sideOf(x.a), sideOf(x.b)].includes(cfg.res[x.id])) delete cfg.res[x.id];
        await saveBracketChamps(cfg);
        await save();
        await addLog(BY, w == null ? "Cleared a playoff result" : "Entered a playoff result", w == null ? g.id : `${cfg.field[w - 1]} won (${g.id})`);
        return send(res, 200, { ok: true });
      }
      case "gmPosted": {
        // GroupMe tab: mark an announcement posted, or undo it. Private to the commissioner, so no public log entry.
        const key = String(b.key || "");
        if (!(/^(pv|live|fri|last|lock|final):\d{4}-w\d{1,2}$/.test(key) || /^aw[rlaf]?:\d{4}$/.test(key) || /^bk[rl]?:\d{4}$/.test(key) || /^an[rlf]?:\d{4}$/.test(key) || /^(bw|bwr|pf):\d{4}$/.test(key) || /^ps:\d{4}-\d{2}-\d{2}$/.test(key))) return fail(res, 400, "Unknown post.");
        const gm = await getKv("groupme", { posted: {} });
        gm.posted = gm.posted || {};
        gm.skipped = gm.skipped || {};
        // Skip marks the post done without posting it (gray Skipped); it shares the posted time list so the queue moves on.
        // Item 66: Posted saves the exact PNG so pickers see it once on their next visit. Undo and Skipped remove it.
        if (b.undo || b.skip) await q("delete from gm_cards where key = $1", [key]);
        else if (typeof b.png === "string" && b.png.length) {
          const png = b.png.replace(/^data:image\/png;base64,/, "");
          if (png.length > 4e6 || !/^[A-Za-z0-9+/=]+$/.test(png)) return fail(res, 400, "That image is too big or not a PNG.");
          await q(`insert into gm_cards (key, kind, wid, posted_at, png) values ($1, $2, $3, now(), $4)
                   on conflict (key) do update set posted_at = now(), png = excluded.png`, [key, key.split(":")[0], key.split(":")[1], png]);
          await q("delete from gm_cards where key not in (select key from gm_cards order by posted_at desc limit 10)");
        }
        if (b.undo) { delete gm.posted[key]; delete gm.skipped[key]; }
        else { gm.posted[key] = new Date().toISOString(); if (b.skip) gm.skipped[key] = true; else delete gm.skipped[key]; }
        // Keep the newest 80 marks so the row stays small.
        gm.posted = Object.fromEntries(Object.entries(gm.posted).sort((x, y) => (x[1] < y[1] ? 1 : -1)).slice(0, 80));
        gm.skipped = Object.fromEntries(Object.keys(gm.skipped).filter((k) => gm.posted[k]).map((k) => [k, true]));
        await setKv("groupme", gm);
        return send(res, 200, { ok: true, posted: gm.posted, skipped: gm.skipped });
      }
      case "config": {
        const cfg = await getConfig();
        if (typeof b.name === "string" && b.name.trim()) cfg.name = b.name.trim().slice(0, 40);
        if (b.teamOverrides && typeof b.teamOverrides === "object") cfg.teamOverrides = b.teamOverrides;
        // Playoffs tab: the Group of Six team the committee names when none is in its top 25, this season only ("" = auto).
        if (typeof b.cfpG6 === "string") cfg.cfpG6 = b.cfpG6.trim() ? { season: cfg.season, team: b.cfpG6.trim().slice(0, 40) } : null;
        await setKv("config", cfg);
        await addLog(BY, b.logAction || "Changed league settings", b.logDetail || "");
        return send(res, 200, { ok: true });
      }
      case "importRankings": {
        if (!b.data || typeof b.data !== "object") return fail(res, 400, "Rankings must be JSON.");
        // Ratings only (for example {"power":{"sp":{...},"vsin":{...}}}): merge into what is saved,
        // keep the polls and the other systems, and leave the weekly snapshot alone.
        const keys = Object.keys(b.data);
        if (keys.length && keys.every((k) => k === "power") && b.data.power && typeof b.data.power === "object") {
          const sys = Object.keys(b.data.power).filter((k) => b.data.power[k] && Array.isArray(b.data.power[k].teams) && b.data.power[k].teams.length);
          if (!sys.length) return fail(res, 400, "No ratings found. Each system needs a teams list.");
          const R = (await getKv("rankings", null)) || {};
          R.power = { ...(R.power || {}) };
          for (const k of sys) R.power[k] = b.data.power[k];
          await setKv("rankings", R);
          const nameOf = { sp: "SP+", vsin: "VSiN", fpi: "FPI" };
          await addLog(BY, "Updated ratings", sys.map((k) => `${nameOf[k] || k} as of ${b.data.power[k].asOf || "today"} (${b.data.power[k].teams.length} teams)`).join("; "));
          return send(res, 200, { ok: true, merged: sys });
        }
        await setKv("rankings", b.data);
        if (b.snapshotWeek) await q("insert into snapshots (week_id, data) values ($1, $2::jsonb) on conflict (week_id) do update set data = excluded.data", [b.snapshotWeek, JSON.stringify(b.data)]);
        await addLog(BY, "Updated rankings", b.snapshotWeek ? `Saved a snapshot for ${b.snapshotWeek}` : "");
        return send(res, 200, { ok: true });
      }
      case "importRedditPoll": {
        let rp;
        try { rp = parseRedditText(b.text); } catch (e) { return fail(res, 400, "That did not look like the r/CFB poll table: " + e.message); }
        const R = (await getKv("rankings", null)) || {};
        R.reddit = { ...rp, asOf: rp.asOf || "pasted " + new Date().toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" }) };
        await setKv("rankings", R);
        await addLog(BY, "Updated rankings", `r/CFB poll ${R.reddit.asOf}, pasted`);
        return send(res, 200, { ok: true, count: rp.teams.length, unknown: rp.unknown });
      }
      default:
        return fail(res, 400, "Unknown action.");
    }
}
