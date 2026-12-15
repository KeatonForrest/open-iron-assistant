#!/usr/bin/env node
// Deliberate-breakage checks (R2). Each entry in breakage-checks.json removes one safeguard with an
// exact string replacement; its test file must then fail. A test that survives the breakage proves
// nothing: test behavior, not implementation.
//
//   pnpm breakage                    # every check
//   pnpm breakage sec-sets-cap ...   # only these ids
//   pnpm breakage --finds            # only verify every check still finds its target (fast; part of pnpm check)
//
// Sequential and dependency-free. Refuses a dirty tree, so restoring a file can never clobber
// uncommitted work, and restores each file in a `finally`, on Ctrl-C and on any exit.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// A deployment's operator can keep checks for their own environments in a second file beside this
// one; it is read when it is there. A test in a plain .mjs file runs under `node --test`.
const checks = ["scripts/breakage-checks.json", "scripts/breakage-checks.maintainer.json"]
  .filter((file) => existsSync(join(root, file)))
  .flatMap((file) => JSON.parse(readFileSync(join(root, file), "utf8")));

const die = (msg, code = 2) => {
  console.error(`breakage: ${msg}`);
  process.exit(code);
};

const findsOnly = process.argv.includes("--finds");
const wanted = process.argv.slice(2).filter((a) => a !== "--finds");
const unknown = wanted.filter((id) => !checks.some((c) => c.id === id));
if (unknown.length) die(`unknown check id(s): ${unknown.join(", ")}`);
const selected = wanted.length ? checks.filter((c) => wanted.includes(c.id)) : checks;

// A check edits one exact string. When that line is reworded the check finds nothing and proves
// nothing, so every find must occur exactly once before anything runs. `--finds` stops here.
function stale(c) {
  const path = join(root, c.file);
  const finds = [c.find].flat();
  const replaces = [c.replace].flat();
  if (finds.length !== replaces.length) return "find and replace differ in number";
  if (finds.some((f, i) => f === replaces[i])) return "replace equals find, so it would break nothing";
  if (!existsSync(path)) return `no such file ${c.file}`;
  if (!existsSync(join(root, c.test))) return `no such test ${c.test}`;
  const source = readFileSync(path, "utf8");
  const counts = finds.map((f) => source.split(f).length - 1);
  return counts.every((n) => n === 1) ? null : `find occurs ${counts.join(", ")} time(s) in ${c.file}, not once`;
}
const repeated = checks.map((c) => c.id).filter((id, i, all) => all.indexOf(id) !== i);
const problems = [...repeated.map((id) => `${id}: id used twice`), ...selected.flatMap((c) => (stale(c) ? [`${c.id}: ${stale(c)}`] : []))];
if (problems.length) die(`${problems.length} check(s) no longer find their target; point each at the line as it now reads:\n  ${problems.join("\n  ")}`, 1);
if (findsOnly) {
  console.log(`breakage: ${selected.length} check(s), every find string occurs exactly once`);
  process.exit(0);
}

const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
if (status.status !== 0) die("git status failed");
if (status.stdout.trim()) die("working tree is dirty; commit or set aside your changes first");

// Workers tests keep SQLite files in $TMPDIR; memtest puts them in /dev/shm, which is small and
// shared with other agents. Fall back to plain pnpm when it's missing or nearly full.
const onPath = (bin) => (process.env.PATH ?? "").split(delimiter).some((d) => existsSync(join(d, bin)));
const shmFreeMb = () => {
  try {
    const s = statfsSync("/dev/shm");
    return (s.bavail * s.bsize) / 2 ** 20;
  } catch {
    return 0;
  }
};
const useMemtest = onPath("memtest") && shmFreeMb() >= 32;

// The file being broken right now, restored on every way out.
let pending = null;
let child = null;
const restore = () => {
  if (pending) writeFileSync(pending.path, pending.original);
  pending = null;
};
process.on("exit", restore);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.on(sig, () => {
    restore();
    child?.kill(sig);
    console.error(`\nbreakage: interrupted (${sig}); file restored`);
    process.exit(130);
  });

function runTest(test) {
  const vitest = ["pnpm", "exec", "vitest", "run", test];
  const cmd = test.endsWith(".mjs") ? ["node", "--test", test] : useMemtest ? ["memtest", ...vitest] : vitest;
  return new Promise((resolve) => {
    child = spawn(cmd[0], cmd.slice(1), { cwd: root, env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      child = null;
      resolve({ code, out });
    });
  });
}
// "Tests  2 failed | 9 passed": a real failing assertion, not a file that didn't load.
// The second pattern of each is `node --test`'s summary ("ℹ fail 1").
const failedTests = (out) => Number((/Tests\s+(\d+) failed/.exec(out) ?? /^ℹ fail (\d+)$/m.exec(out))?.[1] ?? 0);
const testsLine = (out) => (/^\s*Tests\s+.*$/m.exec(out)?.[0] ?? [/^ℹ pass \d+$/m, /^ℹ fail \d+$/m].map((p) => p.exec(out)?.[0].slice(2) ?? "").join(", ")).trim();

console.log(`breakage: ${selected.length} check(s), ${useMemtest ? "via memtest" : "plain pnpm (memtest unavailable or /dev/shm full)"}`);

// Baseline: each test file must pass unbroken, or every check would look "caught".
for (const test of [...new Set(selected.map((c) => c.test))]) {
  const r = await runTest(test);
  if (r.code !== 0) die(`baseline ${test} fails without any breakage:\n${r.out.slice(-2000)}`, 1);
  console.log(`  baseline ok  ${test}  (${testsLine(r.out)})`);
}

const results = [];
for (const c of selected) {
  const path = join(root, c.file);
  const finds = [c.find].flat();
  const replaces = [c.replace].flat();
  const original = existsSync(path) ? readFileSync(path, "utf8") : null;
  const counts = finds.map((f) => (original === null ? 0 : original.split(f).length - 1));
  if (finds.length !== replaces.length || counts.some((n) => n !== 1)) {
    const detail = original === null ? `no such file ${c.file}` : `occurrences: ${counts.join(", ")}`;
    results.push({ c, result: "find-string missing", detail });
    console.log(`  ${c.id}: find-string missing`);
    continue;
  }
  let result, detail;
  try {
    pending = { path, original };
    writeFileSync(path, finds.reduce((s, f, i) => s.replace(f, () => replaces[i]), original));
    const r = await runTest(c.test);
    detail = testsLine(r.out);
    if (r.code === 0) result = "NOT CAUGHT";
    else if (failedTests(r.out) > 0) result = "caught";
    else result = "error"; // non-zero exit without a failing test: the suite broke, not the behavior
  } finally {
    restore();
  }
  results.push({ c, result, detail });
  console.log(`  ${c.id}: ${result}`);
}

const w = Math.max(...results.map((r) => r.c.id.length));
console.log(`\n${"check".padEnd(w)}  ${"result".padEnd(19)}  test  (vitest summary)`);
for (const { c, result, detail } of results) console.log(`${c.id.padEnd(w)}  ${result.padEnd(19)}  ${c.test}  (${detail})`);
const bad = results.filter((r) => r.result !== "caught");
console.log(`\n${results.length - bad.length}/${results.length} caught`);
process.exit(bad.length ? 1 : 0);
