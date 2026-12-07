// Before a kit release: run the static guards from two kit versions over every local theme repo and
// list the findings that appear or disappear.
//
// Exists because a release's guard changes showed their false FAILs mid-task on brand repos. On
// 7 Dec 2026 a manual before/after sweep over 83 local theme repos caught one that two code reviews
// had missed. Read-only: each version's scripts and each repo's theme files are copied into a temp
// folder and the guards run there, one repo and one node process at a time.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { flag, isMain, slashes } from "./platform.mjs";

const KIT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SKIP = new Set(["run-all.mjs", "ship-gate.mjs", "find-state-pages.mjs", "catalogue.mjs"]);
const THEME_DIRS = ["layout", "sections", "snippets", "blocks", "templates", "config", "locales"];
const ASSET_TEXT = /\.(js|mjs|css|liquid|json|svg)$/i;
const GUARD_TIMEOUT = 5 * 60 * 1000;
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_OPTIONAL_LOCKS: "0" };
const STALE = /^release-sweep-(repo-)?[A-Za-z0-9]{6}$/;
const LOCATION = /^[^\s:]+:\d+(:|$)/;
const DID_NOT_CHECK = /not checked|nothing was checked|could not read/i;
const live = new Set();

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
A guard that prints "not checked", "nothing was checked" or "could not read" outside a file:line
finding is NOT CHECKED for that repo. Run one sweep at a time: each start removes the temp folders
an interrupted sweep left behind.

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
  const files = git(kit, ["ls-tree", "-r", "--name-only", ref, "--", "scripts"]).toString().split("\n").filter(Boolean);
  const buf = git(kit, ["cat-file", "--batch"], files.map((f) => `${ref}:${f}`).join("\n") + "\n");
  let pos = 0;
  for (const f of files) {
    const nl = buf.indexOf(10, pos);
    const header = buf.slice(pos, nl).toString();
    pos = nl + 1;
    if (/ missing$/.test(header)) continue;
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

function stageRepo(repo, tmp) {
  let gitDir = null, prefix = "";
  try { [gitDir, prefix = ""] = git(repo, ["rev-parse", "--absolute-git-dir", "--show-prefix"]).toString().split("\n").map((l) => l.trim()); } catch { gitDir = null; }
  if (gitDir) writeFileSync(join(tmp, ".git"), `gitdir: ${gitDir}\n`);
  const root = join(tmp, prefix);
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
export const didNotCheck = (lines) => lines.find((l) => !LOCATION.test(l) && DID_NOT_CHECK.test(l)) || null;

export function runGuard(root, guard) {
  const r = spawnSync(process.execPath, [join(root, "scripts", "qa", guard)], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: GUARD_TIMEOUT });
  const errLines = (r.stderr || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const firstErr = errLines.find((l) => /^\w*Error\b/.test(l)) || errLines[0] || "no output";
  if (r.error || r.status === null) return { error: `did not finish (${r.error ? r.error.message : r.signal})` };
  const lines = problemLines(r.stdout || "").map((l) => countsAsN(slashes(l).split(slashes(root)).join("<root>")));
  const skipped = didNotCheck(lines);
  if (skipped) return { error: `did not check: ${skipped}` };
  if (r.status === 0) return { findings: [] };
  if (!lines.length || /^\s+at .+:\d+:\d+\)?\s*$/m.test(r.stderr || "")) return { error: `crashed: ${firstErr}` };
  return { findings: lines };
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

function runVersion(root, version, guards, repo) {
  installScripts(root, version.dir, repo);
  const findings = [];
  const errors = [];
  for (const g of guards) {
    if (!version.guards.includes(g)) continue;
    const r = runGuard(root, g);
    if (r.error) errors.push({ guard: g, text: `${g} (${version.name}) ${r.error}` });
    else for (const l of r.findings) findings.push(`${g}: ${l}`);
  }
  return { findings, errors };
}

export function sweepRepo(repo, versions, guards) {
  const tmp = mkdtempSync(join(tmpdir(), "release-sweep-repo-"));
  live.add(tmp);
  try {
    const root = stageRepo(repo, tmp);
    const [a, b] = versions.map((v) => runVersion(root, v, guards, repo));
    const errors = [...a.errors, ...b.errors];
    const failed = new Set(errors.map((e) => `${e.guard}: `));
    const kept = (list) => list.filter((l) => ![...failed].some((p) => l.startsWith(p)));
    return { added: onlyIn(kept(a.findings), kept(b.findings)), lost: onlyIn(kept(b.findings), kept(a.findings)), errors: errors.map((e) => e.text) };
  } catch (e) {
    return { added: [], lost: [], errors: [String(e.message).split("\n")[0]] };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
    live.delete(tmp);
  }
}

function removeStale() {
  for (const e of readdirSync(tmpdir(), { withFileTypes: true })) {
    if (e.isDirectory() && STALE.test(e.name)) rmSync(join(tmpdir(), e.name), { recursive: true, force: true });
  }
}

function onSignal() {
  for (const d of live) rmSync(d, { recursive: true, force: true });
  process.exit(130);
}

export function repoReport(name, r) {
  if (!r.added.length && !r.lost.length && !r.errors.length) return `== ${name}: no change\n`;
  const lines = [`== ${name}`];
  for (const e of r.errors) lines.push(`  NOT CHECKED ${e}`);
  for (const l of r.added) lines.push(`  new  ${l}`);
  for (const l of r.lost) lines.push(`  lost ${l}`);
  return lines.join("\n") + "\n";
}

function prepareVersions(opts, work) {
  const label = (ref) => (ref ? git(KIT, ["rev-parse", "--short", `${ref}^{commit}`]).toString().trim() : "working tree");
  const versions = [["from", opts.from], ["to", opts.to]].map(([name, ref]) => {
    const dir = extractScripts(KIT, ref, join(work, name));
    return { name, label: label(ref), dir, guards: guardNames(dir) };
  });
  const all = [...new Set(versions.flatMap((v) => v.guards))].sort();
  const guards = opts.only ? all.filter((g) => g === opts.only) : all;
  if (!guards.length) throw new Error(opts.only ? `no guard named ${opts.only} in either version` : "no guards in either version");
  return { versions, guards };
}

function main() {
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
    const total = { added: 0, lost: 0, notChecked: [] };
    for (const repo of repos) {
      const r = sweepRepo(repo, versions, guards);
      const text = repoReport(basename(repo), r);
      appendFileSync(opts.out, text);
      process.stdout.write(text);
      total.added += r.added.length;
      total.lost += r.lost.length;
      if (r.errors.length) total.notChecked.push(basename(repo));
    }
    const summary = `\n${repos.length} repos: ${total.added} new, ${total.lost} lost, ${total.notChecked.length} NOT CHECKED${total.notChecked.length ? ` (${total.notChecked.join(", ")})` : ""}\nresults: ${opts.out}\n`;
    appendFileSync(opts.out, summary);
    process.stdout.write(summary);
    return total.added || total.notChecked.length ? 1 : 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exit(main());
