// Before a kit release: run the static guards from two kit versions over every local theme repo and
// list the findings that appear or disappear.
//
// Exists because a release's guard changes showed their false FAILs mid-task on brand repos. On
// 7 Dec 2026 a manual before/after sweep over 83 local theme repos caught one that two code reviews
// had missed. Read-only: each version's scripts and each repo's theme files are copied into a temp
// folder and the guards run there, one repo and one node process at a time.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flag, isMain, slashes } from "./platform.mjs";

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["run-all.mjs", "ship-gate.mjs", "find-state-pages.mjs", "catalogue.mjs"]);
const THEME_DIRS = ["layout", "sections", "snippets", "blocks", "templates", "config", "locales"];
const ASSET_TEXT = /\.(js|mjs|css|liquid|json|svg)$/i;
const GUARD_TIMEOUT = 5 * 60 * 1000;
const SAFE = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "safe.directory", GIT_CONFIG_VALUE_0: "*" };
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_OPTIONAL_LOCKS: "0", ...SAFE };
const STALE = /^release-sweep-(repo-)?[A-Za-z0-9]{6}$/;
const LOCATION = /^[^\s:]+:\d+(:|$)/;
const CHECKED_NOTHING = /nothing was checked|could not read the theme as first pulled/i;
const PARTLY = /^(not checked|could not read)\b/i;
const live = new Set();
let running = null;

const HELP = `node scripts/release-sweep.mjs [--from <ref>] [--to <ref>] [--repos <dir>] [--only <guard>] [--out <file>]

Runs every static guard npm run qa runs (scripts/qa/*.mjs except run-all, ship-gate, find-state-pages,
catalogue and *-walk) from two kit versions over every theme repo in a folder, and lists per repo the
findings only --to has (new) and only --from has (lost). Run it before bumping .claude-plugin/plugin.json.

  --from   kit git ref to compare from. Default: the last commit that changed the version in
           .claude-plugin/plugin.json (the last release), or upstream/main if there is none.
  --to     kit git ref to compare to. Default: this checkout's working tree.
  --repos  folder whose subfolders are theme repos (layout/theme.liquid and sections/). Default:
           the folder this kit checkout sits in. Kit checkouts and worktrees are skipped.
  --only   one guard, e.g. no-hard-coded-text.
  --out    results file, appended per repo as it goes. Default: a new file in the temp folder.

Each repo is copied to the temp folder first: its root files, theme folders, text files in assets/ and
scripts/qa/*.json (its baselines). Not copied: design/, parity/, reviews/, .github/ and the rest of
its scripts/. The static guards read none of them; the walks and deploy do, and they are not run here.
A guard that says "nothing was checked" or "could not read the theme as first pulled" is NOT CHECKED
for that repo. Any other line that starts "not checked" or "could not read" skipped one check: it is
listed as "partly not checked", the guard's other findings are still compared, and the exit code does
not change. The copy gets a git folder of its own that reads the repo's history through
objects/info/alternates, so guards that read the theme as first pulled still can, and nothing a guard
runs can write into the repo or its .git. Guards run with git's safe.directory=* (a temp HOME whose
.gitconfig includes yours), so a repo owned by another Windows account is still read.
Findings are each guard's own output, without the "theme as first pulled" subtraction npm run qa makes
and without theme check, so a new finding may be one a brand's qa already accepts. Numbers in a line
that does not start with file:line (a count such as "3 flagged in total") are compared as N.
Run one sweep at a time: each start removes the temp folders an interrupted sweep left behind.

Exits 1 when any repo has a new finding or could not be checked (NOT CHECKED).`;

const git = (cwd, args, input) => execFileSync("git", args, { cwd, input, env: GIT_ENV, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });

export function defaultFrom(kit = KIT) {
  const sha = git(kit, ["log", "-1", "--format=%H", "-G", '"version"', "--", ".claude-plugin/plugin.json"]).toString().trim();
  return sha || "upstream/main";
}

export function parseArgs(argv, kit = KIT) {
  const only = flag("--only", argv);
  return {
    help: argv.includes("--help") || argv.includes("-h"),
    from: flag("--from", argv) || defaultFrom(kit),
    to: flag("--to", argv),
    repos: resolve(flag("--repos", argv) || dirname(kit)),
    only: only ? basename(only).replace(/\.mjs$/, "") + ".mjs" : null,
    out: flag("--out", argv) || join(tmpdir(), `release-sweep-${Date.now()}.txt`),
  };
}

function writeTree(kit, ref, dir) {
  const files = git(kit, ["ls-tree", "-r", "-z", "--name-only", ref, "--", "scripts"]).toString().split("\0").filter(Boolean);
  const buf = git(kit, ["cat-file", "--batch"], files.map((f) => `${ref}:${f}`).join("\n") + "\n");
  let pos = 0;
  for (const f of files) {
    const nl = buf.indexOf(10, pos);
    const header = buf.slice(pos, nl).toString();
    pos = nl + 1;
    if (/ missing$/.test(header)) throw new Error(`could not read ${f} at ${ref}`);
    const size = Number(header.split(" ")[2]);
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), buf.slice(pos, pos + size));
    pos += size + 1;
  }
}

export function extractScripts(kit, ref, dir) {
  if (ref) writeTree(kit, ref, dir);
  else cpSync(join(kit, "scripts"), join(dir, "scripts"), { recursive: true });
  return dir;
}

export function guardNames(versionDir) {
  const qa = join(versionDir, "scripts", "qa");
  if (!existsSync(qa)) return [];
  return readdirSync(qa).filter((f) => f.endsWith(".mjs") && !SKIP.has(f) && !f.endsWith("-walk.mjs")).sort();
}

export function themeRepos(dir, kit = KIT) {
  const isDir = (p) => existsSync(p) && statSync(p).isDirectory();
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => join(dir, d.name))
    .filter((p) => existsSync(join(p, "layout", "theme.liquid")) && isDir(join(p, "sections")))
    .filter((p) => !existsSync(join(p, ".claude-plugin", "plugin.json")) && resolve(p) !== resolve(kit))
    .sort((a, b) => a.localeCompare(b));
}

// A git dir of the sweep's own that reads the repo's history through objects/info/alternates, so a
// guard's git calls (even one that writes, such as git status refreshing the index) never touch the repo.
export function stageGit(repo, top, gitDir) {
  let common, prefix;
  try {
    [common, prefix = ""] = git(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir", "--path-format=relative", "--show-prefix"]).toString().split("\n").map((l) => l.trim());
  } catch { return ""; }
  let head = "ref: refs/heads/main";
  try { head = git(repo, ["rev-parse", "--verify", "-q", "HEAD^{commit}"]).toString().trim() || head; } catch { /* no commit yet: an unborn HEAD, as in the repo */ }
  mkdirSync(join(gitDir, "objects", "info"), { recursive: true });
  writeFileSync(join(gitDir, "objects", "info", "alternates"), `${slashes(join(common, "objects"))}\n`);
  if (existsSync(join(common, "refs"))) cpSync(join(common, "refs"), join(gitDir, "refs"), { recursive: true });
  mkdirSync(join(gitDir, "refs", "heads"), { recursive: true });
  for (const f of ["packed-refs", "shallow"]) if (existsSync(join(common, f))) copyFileSync(join(common, f), join(gitDir, f));
  writeFileSync(join(gitDir, "HEAD"), `${head}\n`);
  writeFileSync(join(gitDir, "config"), "[core]\n\trepositoryformatversion = 0\n\tbare = false\n");
  writeFileSync(join(top, ".git"), `gitdir: ${slashes(gitDir)}\n`);
  return prefix;
}

function stageRepo(repo, tmp) {
  const top = join(tmp, "work");
  mkdirSync(top, { recursive: true });
  const prefix = stageGit(repo, top, join(tmp, "git"));
  const root = join(top, prefix);
  mkdirSync(root, { recursive: true });
  for (const e of readdirSync(repo, { withFileTypes: true })) {
    if (e.isFile() && e.name !== ".git") copyFileSync(join(repo, e.name), join(root, e.name));
  }
  for (const d of THEME_DIRS) if (existsSync(join(repo, d))) cpSync(join(repo, d), join(root, d), { recursive: true });
  if (existsSync(join(repo, "assets"))) {
    cpSync(join(repo, "assets"), join(root, "assets"), { recursive: true, filter: (src) => statSync(src).isDirectory() || ASSET_TEXT.test(src) });
  }
  return root;
}

function installScripts(root, versionDir, repo) {
  rmSync(join(root, "scripts"), { recursive: true, force: true });
  cpSync(join(versionDir, "scripts"), join(root, "scripts"), { recursive: true });
  const own = join(repo, "scripts", "qa");
  if (!existsSync(own)) return;
  for (const f of readdirSync(own)) if (f.endsWith(".json")) copyFileSync(join(own, f), join(root, "scripts", "qa", f));
}

const problemLines = (out) => out.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("known (in baseline)"));
const countsAsN = (l) => (LOCATION.test(l) ? l : l.replace(/\d+/g, "N"));
export const didNotCheck = (lines) => lines.find((l) => !LOCATION.test(l) && CHECKED_NOTHING.test(l)) || null;
const partlyNotChecked = (l) => !LOCATION.test(l) && PARTLY.test(l);

export function guardHome(dir) {
  const own = [join(process.env.HOME || homedir(), ".gitconfig"), join(process.env.HOME || homedir(), ".config", "git", "config")].filter(existsSync);
  const include = own.map((p) => `[include]\n\tpath = ${slashes(p)}\n`).join("");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".gitconfig"), `${include}[safe]\n\tdirectory = *\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return { ...env, HOME: dir, GIT_OPTIONAL_LOCKS: "0" };
}

function runNode(file, cwd, env) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [file], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    running = child;
    const out = [], err = [];
    let timedOut = false;
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, GUARD_TIMEOUT);
    const done = (status, signal, error) => {
      clearTimeout(timer);
      if (running === child) running = null;
      res({ status: timedOut ? null : status, signal: timedOut ? "timed out" : signal, error, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") });
    };
    child.on("error", (e) => done(null, null, e));
    child.on("close", (status, signal) => done(status, signal, null));
  });
}

export async function runGuard(root, guard, env = process.env) {
  const r = await runNode(join(root, "scripts", "qa", guard), root, env);
  const errLines = (r.stderr || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const firstErr = errLines.find((l) => /^\w*Error\b/.test(l)) || errLines[0] || "no output";
  if (r.error || r.status === null) return { error: `did not finish (${r.error ? r.error.message : r.signal})` };
  const lines = problemLines(r.stdout || "").map((l) => countsAsN(slashes(l).split(slashes(root)).join("<root>")));
  const skipped = didNotCheck(lines);
  if (skipped) return { error: `did not check: ${skipped}` };
  const notes = lines.filter(partlyNotChecked);
  const found = lines.filter((l) => !partlyNotChecked(l));
  if (r.status === 0) return { findings: [], notes };
  if (!found.length || /^\s+at .+:\d+:\d+\)?\s*$/m.test(r.stderr || "")) return { error: `crashed: ${firstErr}` };
  return { findings: found, notes };
}

export function onlyIn(a, b) {
  const left = new Map();
  for (const l of a) left.set(l, (left.get(l) || 0) + 1);
  const out = [];
  for (const l of b) {
    if (left.get(l)) left.set(l, left.get(l) - 1);
    else out.push(l);
  }
  return out;
}

async function runVersion(root, version, guards, repo) {
  installScripts(root, version.dir, repo);
  const findings = [];
  const errors = [];
  const notes = [];
  for (const g of guards) {
    if (!version.guards.includes(g)) continue;
    const r = await runGuard(root, g, version.env);
    if (r.error) { errors.push({ guard: g, text: `${g} (${version.name}) ${r.error}` }); continue; }
    for (const l of r.findings) findings.push(`${g}: ${l}`);
    for (const l of r.notes) notes.push(`${g}: ${l}`);
  }
  return { findings, errors, notes };
}

export async function sweepRepo(repo, versions, guards) {
  const tmp = mkdtempSync(join(tmpdir(), "release-sweep-repo-"));
  live.add(tmp);
  try {
    const root = stageRepo(repo, tmp);
    const a = await runVersion(root, versions[0], guards, repo);
    const b = await runVersion(root, versions[1], guards, repo);
    const errors = [...a.errors, ...b.errors];
    const failed = new Set(errors.map((e) => `${e.guard}: `));
    const kept = (list) => list.filter((l) => ![...failed].some((p) => l.startsWith(p)));
    const notes = [...new Set([...a.notes, ...b.notes])];
    return { added: onlyIn(kept(a.findings), kept(b.findings)), lost: onlyIn(kept(b.findings), kept(a.findings)), errors: errors.map((e) => e.text), notes };
  } catch (e) {
    return { added: [], lost: [], errors: [String(e.message).split("\n")[0]], notes: [] };
  } finally {
    remove(tmp);
    live.delete(tmp);
  }
}

function remove(dir) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch (e) { process.stderr.write(`could not remove ${dir} (${e.code || e.message}); the next sweep removes it\n`); }
}

function removeStale() {
  for (const e of readdirSync(tmpdir(), { withFileTypes: true })) {
    if (e.isDirectory() && STALE.test(e.name)) remove(join(tmpdir(), e.name));
  }
}

function onSignal() {
  if (running) running.kill();
  for (const d of live) remove(d);
  process.exit(130);
}

export function repoReport(name, r) {
  if (!r.added.length && !r.lost.length && !r.errors.length && !r.notes.length) return `== ${name}: no change\n`;
  const lines = [`== ${name}`];
  for (const e of r.errors) lines.push(`  NOT CHECKED ${e}`);
  for (const n of r.notes) lines.push(`  partly not checked ${n}`);
  for (const l of r.added) lines.push(`  new  ${l}`);
  for (const l of r.lost) lines.push(`  lost ${l}`);
  return lines.join("\n") + "\n";
}

function prepareVersions(opts, work) {
  const label = (ref) => (ref ? git(KIT, ["rev-parse", "--short", `${ref}^{commit}`]).toString().trim() : "working tree");
  const env = guardHome(join(work, "home"));
  const versions = [["from", opts.from], ["to", opts.to]].map(([name, ref]) => {
    const dir = extractScripts(KIT, ref, join(work, name));
    return { name, label: label(ref), dir, env, guards: guardNames(dir) };
  });
  const all = [...new Set(versions.flatMap((v) => v.guards))].sort();
  const guards = opts.only ? all.filter((g) => g === opts.only) : all;
  if (!guards.length) throw new Error(opts.only ? `no guard named ${opts.only} in either version` : "no guards in either version");
  return { versions, guards };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(HELP); return 0; }
  removeStale();
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, onSignal);
  const work = mkdtempSync(join(tmpdir(), "release-sweep-"));
  live.add(work);
  try {
    const { versions, guards } = prepareVersions(opts, work);
    const repos = themeRepos(opts.repos);
    const head = `release sweep: ${versions[0].label} -> ${versions[1].label}, ${guards.length} guards, ${repos.length} repos in ${opts.repos}\n`;
    writeFileSync(opts.out, head);
    process.stdout.write(head);
    const total = { added: 0, lost: 0, notChecked: [], partly: 0 };
    for (const repo of repos) {
      const r = await sweepRepo(repo, versions, guards);
      const text = repoReport(basename(repo), r);
      appendFileSync(opts.out, text);
      process.stdout.write(text);
      total.added += r.added.length;
      total.lost += r.lost.length;
      if (r.errors.length) total.notChecked.push(basename(repo));
      if (r.notes.length) total.partly += 1;
    }
    const names = total.notChecked.length ? ` (${total.notChecked.join(", ")})` : "";
    const summary = `\n${repos.length} repos: ${total.added} new, ${total.lost} lost, ${total.notChecked.length} NOT CHECKED${names}, ${total.partly} partly not checked\nresults: ${opts.out}\n`;
    appendFileSync(opts.out, summary);
    process.stdout.write(summary);
    return total.added || total.notChecked.length ? 1 : 0;
  } finally {
    remove(work);
    live.delete(work);
  }
}

if (isMain(import.meta.url)) main().then((code) => process.exit(code), (e) => { console.error(e.message); process.exit(2); });
