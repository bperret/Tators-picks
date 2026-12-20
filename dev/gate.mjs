// The check Vercel runs before every deploy. A failure stops the deploy and the old version stays live.
// It runs every script through a syntax check, then the automation tests on an in-memory database.
// The full suite (npm test) also drives a real browser. Vercel has none, so run npm test by hand before a push.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
let bad = 0;
const fail = (m) => { bad++; console.log("FAIL", m); };
const html = fs.readFileSync(path.join(dir, "public/index.html"), "utf8");
for (const m of html.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/g)) try { new vm.Script(m[1]); } catch (e) { fail(`public/index.html: ${e.message}`); }
for (const d of ["api", "lib", "data"]) for (const f of fs.readdirSync(path.join(dir, d))) if (f.endsWith(".js")) {
  const r = spawnSync(process.execPath, ["--check", path.join(dir, d, f)], { encoding: "utf8" });
  if (r.status) fail(`${d}/${f}: ${r.stderr.split("\n").slice(0, 5).join(" ")}`);
}
// Only PATH and HOME are passed on, so the tests can never see the live database address or secrets.
if (!bad) {
  const r = spawnSync(process.execPath, [path.join(dir, "dev/auto-test.mjs")], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
  const pass = (r.stdout.match(/^PASS/gm) || []).length;
  (r.stdout.match(/^FAIL.*/gm) || []).forEach((l) => { bad++; console.log(l); });
  if (r.status && !bad) fail("the automation tests stopped early: " + r.stderr.slice(-600));
  if (pass < 150) fail(`only ${pass} automation checks ran`);
  console.log(`${pass} automation checks passed`);
}
process.exit(bad ? 1 : 0);
