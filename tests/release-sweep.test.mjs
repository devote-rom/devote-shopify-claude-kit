// The release sweep lists the guard findings a kit version adds or loses across local theme repos,
// and leaves the kit checkout and every theme repo as it found them.
//
// Exists because on 7 Dec 2026 a manual sweep over 83 theme repos caught a false FAIL in a release
// that two code reviews had missed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { didNotCheck } from "../scripts/release-sweep.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

const put = (f, body) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };
const git = (cwd, ...a) => execFileSync("git", a, { cwd, env: GIT_ENV, encoding: "utf8", stdio: "pipe" });
const commitAll = (cwd, msg) => { git(cwd, "add", "-A"); git(cwd, "commit", "-qm", msg); };

function guard(marker, crash = false, note = false) {
  return `import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const hits = readdirSync(join(ROOT, "sections")).filter((f) => readFileSync(join(ROOT, "sections", f), "utf8").includes(${JSON.stringify(marker)}));
${crash ? 'if (hits.length) throw new Error("boom");' : ""}
${note ? 'console.log("  not checked: no sections/header.liquid, so the header H1 was not looked for");' : ""}
for (const f of hits) console.log("  sections/" + f + ":1: flagged");
if (hits.length) console.log("  " + hits.length + " flagged in total");
process.exit(hits.length ? 1 : 0);
`;
}

const FIRST_COMMIT = `import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
try { execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], { cwd: ROOT, env, stdio: "pipe" }); }
catch { console.log("  fake: could not read the theme as first pulled, so nothing was checked"); process.exit(1); }
`;

const WRITES_GIT = FIRST_COMMIT + `execFileSync("git", ["status", "--porcelain"], { cwd: ROOT, env, stdio: "pipe" });
execFileSync("git", ["tag", "-f", "swept"], { cwd: ROOT, env, stdio: "pipe" });
execFileSync("git", ["update-ref", "refs/heads/swept", "HEAD"], { cwd: ROOT, env, stdio: "pipe" });
`;

const SAFE_DIRECTORY = `import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
let safe = "";
try { safe = execFileSync("git", ["config", "--get-all", "safe.directory"], { cwd: ROOT, env, encoding: "utf8", stdio: "pipe" }); } catch {}
if (!safe.split(/\\r?\\n/).includes("*")) { console.log("  fake: could not read the theme as first pulled, so nothing was checked"); process.exit(1); }
`;

const SLOW = 'if (process.env.SWEEP_SLOW) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);\n';

function setup(before, after, { gitless = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "release-sweep-test-"));
  const kit = join(dir, "kit"), repos = join(dir, "repos");
  for (const f of ["release-sweep.mjs", "platform.mjs"]) put(join(kit, "scripts", f), readFileSync(join(KIT, "scripts", f)));
  put(join(kit, ".claude-plugin", "plugin.json"), '{ "version": "1.0.0" }\n');
  put(join(kit, "scripts", "qa", "fake.mjs"), before);
  git(kit, "init", "-q");
  commitAll(kit, "1.0.0");
  put(join(kit, "scripts", "qa", "fake.mjs"), after);
  put(join(kit, "notes.txt"), "next\n");
  commitAll(kit, "change the guard");
  for (const [name, sections] of [["one", { one: "<p>OLD</p>\n", spare: "<p>KEEP OLD</p>\n" }], ["two", { two: "<p>NEW</p>\n" }]]) {
    const repo = join(repos, name);
    put(join(repo, "layout", "theme.liquid"), "<html></html>\n");
    for (const [f, body] of Object.entries(sections)) put(join(repo, "sections", `${f}.liquid`), body);
    if (gitless.includes(name)) continue;
    git(repo, "init", "-q");
    commitAll(repo, "theme");
  }
  const tmp = join(dir, "tmp");
  mkdirSync(tmp);
  const args = [join(kit, "scripts", "release-sweep.mjs"), "--repos", repos, "--out", join(dir, "out.txt")];
  const opts = (env) => ({ cwd: kit, env: { ...GIT_ENV, TMP: tmp, TEMP: tmp, TMPDIR: tmp, ...env }, encoding: "utf8" });
  const run = (env = {}) => spawnSync(process.execPath, args, opts(env));
  const start = (env = {}) => spawn(process.execPath, args, opts(env));
  const clean = () => [kit, join(repos, "one"), join(repos, "two")].every((p) => git(p, "--no-optional-locks", "status", "--porcelain", "--ignored") === "");
  const leftovers = () => readdirSync(tmp).filter((f) => f.startsWith("release-sweep-"));
  return { dir, repos, run, start, clean, leftovers, out: () => readFileSync(join(dir, "out.txt"), "utf8") };
}

test("a guard change that adds a finding lists it as new and exits 1", () => {
  const t = setup(guard("NONE"), guard("NEW"));
  try {
    const r = t.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /== two\n {2}new {2}fake\.mjs: sections\/two\.liquid:1: flagged/);
    assert.match(r.stdout, /== one: no change/);
    assert.match(t.out(), /2 repos: 2 new, 0 lost, 0 NOT CHECKED/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a guard change that removes a finding lists it as lost and exits 0, whatever its count line says", () => {
  const t = setup(guard("OLD"), guard("KEEP"));
  try {
    const r = t.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /== one\n {2}lost fake\.mjs: sections\/one\.liquid:1: flagged\n/);
    assert.doesNotMatch(r.stdout, /flagged in total/);
    assert.match(r.stdout, /2 repos: 0 new, 1 lost, 0 NOT CHECKED/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("no change in what the guards find exits 0", () => {
  const t = setup(guard("OLD"), guard("OLD") + "\n");
  try {
    const r = t.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /2 repos: 0 new, 0 lost, 0 NOT CHECKED/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a repo whose guard crashes is NOT CHECKED and exits 1", () => {
  const t = setup(guard("NEW"), guard("NEW", true));
  try {
    const r = t.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /== two\n {2}NOT CHECKED fake\.mjs \(to\) crashed: .*boom/);
    assert.match(r.stdout, /0 new, 0 lost, 1 NOT CHECKED \(two\)/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

function snapshot(dir) {
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { const s = statSync(p); files.push(`${p} ${s.size} ${s.mtimeMs}`); }
    }
  };
  walk(dir);
  return files.sort();
}

test("the kit checkout and the theme repos are unchanged afterwards, .git included", () => {
  const t = setup(WRITES_GIT, WRITES_GIT + "\n");
  try {
    const later = new Date(Date.now() + 60000);
    utimesSync(join(t.repos, "one", "sections", "one.liquid"), later, later);
    const before = snapshot(t.repos);
    const r = t.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /== one: no change\n== two: no change/);
    assert.deepEqual(snapshot(t.repos), before, "a file in a theme repo or its .git changed");
    assert.ok(t.clean(), "git status is not clean");
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a repo whose guard says it checked nothing is NOT CHECKED and exits 1", () => {
  const t = setup(FIRST_COMMIT, FIRST_COMMIT + "\n", { gitless: ["two"] });
  try {
    const r = t.run();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /== one: no change/);
    assert.match(r.stdout, /== two\n {2}NOT CHECKED fake\.mjs \(from\) did not check: fake: could not read the theme as first pulled/);
    assert.match(r.stdout, /0 new, 0 lost, 1 NOT CHECKED \(two\)/);
    assert.equal(didNotCheck(['sections/a.liquid:3: text "Could not read your cart, nothing was checked"']), null);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a killed run leaves no temp folder behind", async () => {
  const t = setup(SLOW + guard("OLD"), SLOW + guard("OLD") + "\n");
  try {
    const child = t.start({ SWEEP_SLOW: "1" });
    const exited = new Promise((res) => child.on("exit", (code) => res(code)));
    const deadline = Date.now() + 30000;
    while (!t.leftovers().some((f) => f.startsWith("release-sweep-repo-"))) {
      assert.ok(Date.now() < deadline, "the sweep never started a repo");
      await new Promise((res) => setTimeout(res, 100));
    }
    child.kill("SIGINT");
    const code = await exited;
    if (process.platform !== "win32") {
      assert.equal(code, 130);
      assert.deepEqual(t.leftovers(), []);
    }
    t.run();
    assert.deepEqual(t.leftovers(), []);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a guard that skips one check still compares its other findings and lists the skip without failing", () => {
  const t = setup(guard("OLD", false, true), guard("KEEP", false, true));
  try {
    const r = t.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /== one\n {2}partly not checked fake\.mjs: not checked: no sections\/header\.liquid/);
    assert.match(r.stdout, /\n {2}lost fake\.mjs: sections\/one\.liquid:1: flagged\n/);
    assert.match(r.stdout, /== two\n {2}partly not checked fake\.mjs: not checked: no sections\/header\.liquid/);
    assert.match(r.stdout, /2 repos: 0 new, 1 lost, 0 NOT CHECKED, 2 partly not checked/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});

test("a guard's git calls trust every repo, so one owned by another account is still checked", () => {
  const t = setup(SAFE_DIRECTORY, SAFE_DIRECTORY + "\n");
  try {
    const r = t.run();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /== one: no change\n== two: no change/);
  } finally { rmSync(t.dir, { recursive: true, force: true }); }
});
