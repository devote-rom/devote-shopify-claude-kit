// install.sh adds every ignore line it needs, each on its own, whatever the repo already lists.
//
// Exists because on one brand repo (27 Nov 2026) .gitignore already had node_modules/, and the
// installer added /parity/ and .deploy.lock/ only when node_modules/ was missing: the walks then
// left 91 MB of screenshots in parity/ showing as untracked. .shopifyignore had the same shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "install.sh")); // this file is also copied into brand repos
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function install(repo, bin) {
  const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin", ...(process.env.PATH || "").split(delimiter)].join(delimiter);
  const r = spawnSync("sh", [join(KIT, "install.sh")], { cwd: repo, env: { ...GIT_ENV, PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

const put = (f, body) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };

// A theme repo with the given ignore files, installed into twice. npm, npx and claude are stubs
// that do nothing, so there is no network.
function installedTwice(dir, gitignore, shopifyignore) {
  const repo = join(dir, "repo"), bin = join(dir, "bin");
  put(join(repo, "sections", "main.liquid"), "<p>x</p>\n");
  put(join(repo, ".gitignore"), gitignore);
  if (shopifyignore !== undefined) put(join(repo, ".shopifyignore"), shopifyignore);
  execFileSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
  for (const cli of ["npm", "npx", "claude"]) {
    put(join(bin, cli), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, cli), 0o755);
  }
  install(repo, bin);
  install(repo, bin);
  return repo;
}

const ignored = (repo, path) => spawnSync("git", ["check-ignore", "-q", "--no-index", path], { cwd: repo, env: GIT_ENV }).status === 0;

test("ignore lines are added one by one, never skipped because one of them is already there", { skip: !inKit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "install-ignores-"));
  try {
    // Saved on Windows, with CRLF line ends: grep on macOS read "/parity/\r" as another line and
    // added /parity/ again on every install.
    const repo = installedTwice(dir, "node_modules/\r\n/parity/\r\n", "design/\n");

    const lines = (f) => readFileSync(join(repo, f), "utf8").split(/\r?\n/).filter(Boolean);
    const git = lines(".gitignore"), shop = lines(".shopifyignore");
    for (const l of ["node_modules/", "/parity/", ".deploy.lock/", "/design/visual-baseline/", ".theme-incoming/", ".release-approval.json", ".qa-pass.json", ".storefront-password"]) {
      assert.equal(git.filter((x) => x === l).length, 1, `.gitignore should list ${l} once:\n${git.join("\n")}`);
    }
    for (const l of ["config/settings_data.json", "templates/*.json", "sections/*.json", "locales/*.json", ".theme-incoming/", "node_modules/", "parity/", "design/", "scripts/"]) {
      assert.equal(shop.filter((x) => x === l).length, 1, `.shopifyignore should list ${l} once:\n${shop.join("\n")}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// DEVOTE-KIT.md says to commit releases.log after a release, and a brand .gitignore with *.log hid
// it: git status never showed it and it had to be added with git add -f (15 Dec 2026).
test("releases.log is not ignored when a rule in .gitignore would hide it, and the exception is added once", { skip: !inKit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "install-ignores-"));
  try {
    const repo = installedTwice(dir, "node_modules/\n*.log\n");
    assert.equal(ignored(repo, "releases.log"), false, "releases.log should not be ignored after install");
    assert.equal(ignored(repo, "npm-debug.log"), true, "other .log files should stay ignored");
    const git = readFileSync(join(repo, ".gitignore"), "utf8").split(/\r?\n/);
    assert.equal(git.filter((x) => x === "!releases.log").length, 1, git.join("\n"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an exception for releases.log above the rule that hides it is not enough: one is added below", { skip: !inKit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "install-ignores-"));
  try {
    const repo = installedTwice(dir, "!releases.log\nlogs/\n*.log\n");
    assert.equal(ignored(repo, "releases.log"), false, "releases.log should not be ignored after install");
    const git = readFileSync(join(repo, ".gitignore"), "utf8").split(/\r?\n/).filter(Boolean);
    assert.equal(git.lastIndexOf("!releases.log") > git.indexOf("*.log"), true, git.join("\n"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("no exception for releases.log is added when nothing hides it", { skip: !inKit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "install-ignores-"));
  try {
    const repo = installedTwice(dir, "node_modules/\n");
    assert.equal(ignored(repo, "releases.log"), false);
    assert.equal(readFileSync(join(repo, ".gitignore"), "utf8").includes("releases.log"), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
