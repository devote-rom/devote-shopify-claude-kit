// npm run qa passes problems the theme already had when it was first pulled, and fails new ones.
//
// Exists because on one build (Nov 2026) the live theme came with offences against five guards,
// so the pre-push hook blocked every push for problems nobody on the build had made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const GUARD = "liquid-no-filters-in-tags.mjs";
const BAD = "{% if product.title | upcase == 'X' %}x{% endif %}\n";

function repoWith(files) {
  const repo = mkdtempSync(join(tmpdir(), "first-pulled-test-"));
  const put = (f, body) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); };
  for (const [f, body] of Object.entries(files)) put(f, body);
  const git = (...a) => execFileSync("git", a, { cwd: repo, env: GIT_ENV, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "theme as downloaded");
  // The kit's code only. A brand repo's *-baseline.json files point at its own history (a "from"
  // commit), which this temporary repo does not have, so every guard failed there (Nov 2026).
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  // No Shopify CLI on PATH, so theme check says NOT CHECKED instead of running for real.
  const env = { ...GIT_ENV, PATH: dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]) };
  const qa = () => spawnSync(process.execPath, [join(repo, "scripts", "qa", "run-all.mjs")], { cwd: repo, env, encoding: "utf8" }).stdout;
  // Commits the theme folders only, so the kit's scripts stay out of the history like an untracked copy.
  const commit = (msg) => { git("add", "-A", "--", ".", ":!scripts"); git("commit", "-qm", msg); return git("rev-parse", "HEAD").toString().trim(); };
  return { repo, put, qa, commit };
}

test("a problem the first-pulled theme already had passes, even after its line moves", () => {
  const { repo, put, qa } = repoWith({ "sections/old.liquid": BAD });
  try {
    put("sections/old.liquid", "<p>a new first line</p>\n" + BAD);
    const out = qa();
    assert.match(out, new RegExp(`ok   ${GUARD} \\(1 problem the theme already had`), out);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("a problem the build added fails, and only it is listed", () => {
  const { repo, put, qa } = repoWith({ "sections/old.liquid": BAD });
  try {
    put("sections/new.liquid", BAD);
    const out = qa();
    assert.match(out, new RegExp(`FAIL ${GUARD}`), out);
    assert.match(out, /sections\/new\.liquid:1:/);
    assert.doesNotMatch(out, /sections\/old\.liquid:1:/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// One older theme (30 Nov 2026) had lacked nine text keys for years, and translation-keys-exist.mjs
// blocked every push on them.
test("a text key the first-pulled theme already lacked passes; one the build adds fails", () => {
  const { repo, put, qa } = repoWith({
    "locales/en.default.json": '{ "general": { "close": "Close" } }\n',
    "layout/theme.liquid": "<title>{{ 'general.meta.page' | t }}</title>\n",
  });
  try {
    put("layout/theme.liquid", "<html>\n<title>{{ 'general.meta.page' | t }}</title>\n");
    const inherited = qa();
    assert.match(inherited, /ok   translation-keys-exist\.mjs \(1 problem the theme already had/, inherited);
    put("sections/new.liquid", "{{ 'general.open' | t }}\n");
    const added = qa();
    assert.match(added, /FAIL translation-keys-exist\.mjs/, added);
    assert.match(added, /sections\/new\.liquid:1: 'general\.open'/);
    assert.doesNotMatch(added, /layout\/theme\.liquid:2: 'general\.meta\.page'/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("a second copy of an inherited problem in the same file still fails", () => {
  const { repo, put, qa } = repoWith({ "sections/old.liquid": BAD });
  try {
    put("sections/old.liquid", BAD + BAD);
    assert.match(qa(), new RegExp(`FAIL ${GUARD}`));
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// find-state-pages.mjs reads the live store's catalogue. Run as a guard it failed npm run qa (and
// so every git push) whenever Shopify was rate limiting the machine (a B2B store, 1 Dec 2026).
test("npm run qa never runs find-state-pages.mjs: it reads the store, deploy runs it", () => {
  const { repo, qa } = repoWith({ "sections/ok.liquid": "<p>ok</p>\n" });
  try {
    const out = qa();
    assert.match(out, /ok   liquid-no-filters-in-tags\.mjs/, out);
    assert.doesNotMatch(out, /find-state-pages\.mjs/, out);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// On a long-lived brand repo (Dec 2026) npm run qa failed four guards, every one on a file that came
// in with a Live Sync commit years after the first pull: other teams' work on live, not the task's.
// Every push then needed SKIP_QA=1, so there was never a QA pass and approve and release refused.
test("a problem a Live Sync brought in passes; the same problem in the branch's own commit fails", () => {
  const { repo, put, qa, commit } = repoWith({ "sections/old.liquid": "<p>ok</p>\n" });
  try {
    put("sections/from-live.liquid", BAD);
    commit("Live Sync (another team's work on live)");
    const synced = qa();
    assert.match(synced, new RegExp(`ok   ${GUARD} \\(1 problem the theme already had at [0-9a-f]{7}, live as last synced`), synced);
    put("sections/mine.liquid", BAD);
    commit("feat: a new section");
    const added = qa();
    assert.match(added, new RegExp(`FAIL ${GUARD}`), added);
    assert.match(added, /sections\/mine\.liquid:1:/);
    assert.doesNotMatch(added, /sections\/from-live\.liquid:1:/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("with no Live Sync commit the first pull is the comparison, and a Staging Sync is not live", () => {
  const { repo, put, qa, commit } = repoWith({ "sections/old.liquid": "<p>ok</p>\n" });
  try {
    put("sections/from-staging.liquid", BAD);
    commit("Staging Sync (the task's preview theme)");
    const out = qa();
    assert.match(out, new RegExp(`FAIL ${GUARD}`), out);
    assert.match(out, /sections\/from-staging\.liquid:1:/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// A QA round can sync live again on top of the task's commits. Only the files that sync changed
// are live's; a file the task added before it, and the sync left alone, is still the task's.
test("a Live Sync after the task's commits does not hide what the task added before it", () => {
  const { repo, put, qa, commit } = repoWith({ "sections/old.liquid": "<p>ok</p>\n" });
  try {
    put("sections/mine.liquid", BAD);
    commit("feat: a new section");
    put("sections/from-live.liquid", BAD);
    commit("Live Sync");
    const out = qa();
    assert.match(out, new RegExp(`FAIL ${GUARD}`), out);
    assert.match(out, /sections\/mine\.liquid:1:/);
    assert.doesNotMatch(out, /sections\/from-live\.liquid:1:/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// hard-coded-text-baseline.json's "from" is written by hand as the theme as downloaded. A Live Sync
// older than it is already in it, so only Live Syncs after it count; the newer of the two wins.
test("a Live Sync older than the baseline's from commit does not count", () => {
  const { repo, put, qa, commit } = repoWith({ "sections/old.liquid": "<p>ok</p>\n" });
  try {
    put("sections/a.liquid", BAD);
    commit("Live Sync (the old theme)");
    put("sections/a.liquid", "<p>fresh theme</p>\n");
    const from = commit("A fresh theme, as downloaded");
    writeFileSync(join(repo, "scripts", "qa", "hard-coded-text-baseline.json"), JSON.stringify({ from, files: {} }));
    put("sections/a.liquid", "<p>fresh theme</p>\n" + BAD);
    const out = qa();
    assert.match(out, new RegExp(`FAIL ${GUARD}`), out);
    assert.match(out, /sections\/a\.liquid:2:/);
    put("sections/b.liquid", BAD);
    commit("Live Sync (after the fresh theme)");
    put("sections/a.liquid", "<p>fresh theme</p>\n");
    const synced = qa();
    assert.match(synced, new RegExp(`ok   ${GUARD} \\(1 problem`), synced);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// A merge brings in another branch's code, whatever its message says. git log lists no files for a
// merge by default and live-synced.mjs passes --no-merges as well; this fails if both ever change.
test("a merge commit titled Live Sync does not count as live", () => {
  const { repo, put, qa, commit } = repoWith({ "sections/old.liquid": "<p>ok</p>\n" });
  const git = (...a) => execFileSync("git", a, { cwd: repo, env: GIT_ENV, stdio: "pipe" }).toString().trim();
  try {
    const main = git("rev-parse", "--abbrev-ref", "HEAD");
    git("checkout", "-qb", "side");
    put("sections/side.liquid", BAD);
    commit("feat: side work");
    git("checkout", "-q", main);
    put("sections/main.liquid", "<p>main</p>\n");
    commit("chore: main moves on");
    git("merge", "--no-ff", "-qm", "Live Sync (really a merge)", "side");
    const out = qa();
    assert.match(out, new RegExp(`FAIL ${GUARD}`), out);
    assert.match(out, /sections\/side\.liquid:1:/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
