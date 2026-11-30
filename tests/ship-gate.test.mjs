// The gate's own tests. Run with: npm test
//
// Every rule in ship-gate.mjs is a pure function for this reason: the awkward
// combinations are answerable here rather than by publishing a real theme to find
// out. If you change a rule, change its case here in the same commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPublish,
  pushesEditorFilesDirectly,
  pushesMerchantFiles,
  mergeVerdict,
  codeReviewRecorded,
  verifiedWidths,
  previewLinked,
  mergeTargets,
  makesApproval,
  writesApprovalFile,
  isGitPush,
  skipsQa,
  pushesOutsideRoot,
  isLivePullOnly,
  themeFoldersDirty,
} from "../scripts/qa/ship-gate.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

test("rule 5: Claude never makes an approval, however it is spelled", () => {
  for (const cmd of [
    'npm run approve -- --by "Marcel"',
    "node scripts/approve.mjs --by Marcel",
    "echo '{}' > .release-approval.json",
    "cp /tmp/x .release-approval.json",
    'cd theme && npm run approve -- --by "A"',
  ]) assert.equal(makesApproval(cmd), true, cmd);
  assert.equal(writesApprovalFile("/Users/a/repo/.release-approval.json"), true);
  assert.equal(writesApprovalFile(".release-approval.json"), true);
});

test("rule 5: releasing, deploying and other files stay allowed", () => {
  for (const cmd of ["npm run release", "npm run deploy", "npm run deploy -- --skip-walks", "git commit -m 'Release'"]) {
    assert.equal(makesApproval(cmd), false, cmd);
  }
  for (const cmd of [
    "git add scripts/approve.mjs",
    'git -C "/Users/a/Client Themes/acme" add scripts/approve.mjs tests/approval.test.mjs',
    "git diff -- scripts/approve.mjs",
    "git show HEAD:scripts/approve.mjs",
    "git commit -m 'Devote Shopify kit 1.2.3' && git log --stat -1 -- scripts/approve.mjs",
  ]) assert.equal(makesApproval(cmd), false, cmd);
  for (const cmd of [
    "git add scripts/approve.mjs && npm run approve -- --by A",
    "git show HEAD:.release-approval.json > .release-approval.json",
    "git checkout -- .release-approval.json",
    "git diff --output=.release-approval.json HEAD~1 -- scripts/approve.mjs",
  ]) assert.equal(makesApproval(cmd), true, cmd);
  assert.equal(writesApprovalFile("/Users/a/repo/scripts/approval.mjs"), false);
  assert.equal(writesApprovalFile("/Users/a/repo/releases.log"), false);
  assert.equal(writesApprovalFile(""), false);
});

test("rule 5: a read or stage step that can run a program through config is not exempt", () => {
  for (const cmd of [
    "git -c alias.st=!npm\\ run\\ approve status",
    "git -c alias.add=!scripts/approve.mjs add .",
    "git -c alias.add=!node\\ scripts/approve.mjs add .",
    "git -c core.pager=scripts/approve.mjs log",
    "git -c alias.add='!npm run approve -- --by x' add .",
    "git --config-env core.pager=P log -- scripts/approve.mjs",
    "git --exec-path=/tmp/x status -- scripts/approve.mjs",
    "git --git-dir=/tmp/x/.git log -- scripts/approve.mjs",
    'git config core.pager sh; git log -1 --format="npm run approve"',
    'export GIT_PAGER=sh; git log -1 --format="npm run approve"',
    'export PAGER=sh && git log -1 --format="npm run approve"',
    'export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=sh; git log -1 --format="npm run approve"',
    "git config alias.st '!npm run approve'; git st",
  ]) assert.equal(makesApproval(cmd), true, cmd);
  for (const cmd of [
    "git --no-pager diff -- scripts/approve.mjs",
    'git -C "/Users/a/Client Themes/acme" --no-pager log -1 -- scripts/approve.mjs',
  ]) assert.equal(makesApproval(cmd), false, cmd);
});

test("rule 4: an option value with an escaped space, --config-env, or an unknown option still leaves a push", () => {
  for (const cmd of [
    "git -C a\\ b push",
    "git -C 'a b' push origin x",
    "git --config-env a=B push",
    "git --config-env=a=B push",
    "git --git-dir=a\\ b/.git push",
    "git --some-new-option value push",
    "git -x push",
  ]) assert.equal(isGitPush(cmd), true, cmd);
  for (const cmd of [
    "git -p stash push",
    "git --no-pager --literal-pathspecs stash push -m x",
    "git -C a\\ b stash push",
  ]) assert.equal(isGitPush(cmd), false, cmd);
});

test("rule 4: a git push is checked, a git stash push is not", () => {
  for (const cmd of [
    "git push",
    "git push origin main",
    "cd theme && git push -u origin hotfix/x",
    'git -C "/Users/a/Client Themes/acme" push origin develop',
    "git -c core.sshCommand=ssh --no-pager push",
    "GIT_SSH_COMMAND='ssh -i key' git push origin main",
  ]) assert.equal(isGitPush(cmd), true, cmd);
  for (const cmd of ["git stash push -- snippets", "git stash push -m 'before Live Sync' -- sections", "git status", "shopify theme push --unpublished"]) {
    assert.equal(isGitPush(cmd), false, cmd);
  }
});

test("rule 4: push is only a push as git's own subcommand, never after another one", () => {
  for (const cmd of [
    "git stash push",
    "git stash push -m x -- f",
    'git stash push -m "before Live Sync" -- design/state-pages.json',
    "git -C theme stash push -m x",
    "git --no-pager stash push",
    "git subtree push --prefix=dist origin gh-pages",
    "git -c core.pager=cat subtree push --prefix dist origin x",
  ]) assert.equal(isGitPush(cmd), false, cmd);
  for (const cmd of [
    "git push",
    "git -C dir push",
    "git -c k=v push",
    "git -c k=v --no-pager push origin main",
  ]) assert.equal(isGitPush(cmd), true, cmd);
});

test("rule 4: a push named inside quotes or a heredoc is data, not a push", () => {
  for (const cmd of [
    'grep -rn "deny | git push" scripts',
    "grep -E 'a|git push' notes.md",
    'git commit -m "fix: gate; git push now waits for qa"',
    'echo "then run: SKIP_QA=1 git push"',
    "cat >> notes.md <<'EOF'\nthen: a && git push\nEOF",
  ]) assert.equal(isGitPush(cmd), false, cmd);
  for (const cmd of [
    "npm test && git push",
    "git status\ngit push origin main",
    'git commit -m "a | b" && git push',
    "echo $(git push)",
    'bash -c "git status; git push"',
    "cat <<'EOF' | bash\ngit push\nEOF",
  ]) assert.equal(isGitPush(cmd), true, cmd);
});

test("rule 4: SKIP_QA=1 in front of every push skips the checks, as the deny message says", () => {
  for (const cmd of [
    "SKIP_QA=1 git push origin HEAD",
    'cd "/Users/a/Client Themes/acme" && SKIP_QA=1 git push -u origin hotfix/x',
    "GIT_SSH_COMMAND='ssh -i key' SKIP_QA=1 git push",
  ]) assert.equal(skipsQa(cmd), true, cmd);
  for (const cmd of [
    "git push",
    "SKIP_QA=0 git push",
    "SKIP_QA=1 git fetch && git push",
    "SKIP_QA=1 git push origin a && git push origin b",
    "echo SKIP_QA=1 && git push",
    "XSKIP_QA=1 git push",
    "SKIP_QA=1 npm run qa",
  ]) assert.equal(skipsQa(cmd), false, cmd);
});

test("rule 4: a push wrapped in env, command or sudo is still a push", () => {
  for (const cmd of [
    "env FOO=1 git push",
    "env git push origin main",
    "env -i PATH=/usr/bin git push",
    "env -u GIT_DIR git push",
    "command git push",
    "sudo git push",
    "sudo -u deploy git push origin main",
    "sudo -E env FOO=1 git -C theme push",
    "GIT_TRACE=1 env FOO=1 git push",
    "cd theme && env FOO=1 git push -u origin hotfix/x",
  ]) assert.equal(isGitPush(cmd), true, cmd);
  for (const cmd of [
    "env FOO=1 git status",
    "command -v git",
    "sudo git stash push",
    "env git subtree push --prefix dist origin x",
    "env FOO=1 npm run deploy",
  ]) assert.equal(isGitPush(cmd), false, cmd);
});

test("rule 4: SKIP_QA=1 among env's or sudo's assignments skips the checks too", () => {
  for (const cmd of [
    "env SKIP_QA=1 git push origin HEAD",
    "env FOO=1 SKIP_QA=1 git push",
    "SKIP_QA=1 env git push",
    "sudo SKIP_QA=1 git push",
  ]) assert.equal(skipsQa(cmd), true, cmd);
  for (const cmd of [
    "env FOO=1 git push",
    "env SKIP_QA=0 git push",
    "command git push",
    "env SKIP_QA=1 git fetch && git push",
    "env SKIP_QA=1 git push origin a && sudo git push origin b",
  ]) assert.equal(skipsQa(cmd), false, cmd);
});

const outside = (cmd, o) => pushesOutsideRoot(cmd, { env: {}, ...o });
const fwd = (p) => p.replace(/\\/g, "/");
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: GIT_ENV, stdio: "pipe" });
function gitRepo(dir, remote) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  if (remote) git(dir, "remote", "add", "origin", remote);
}
function twoRepos() {
  const base = mkdtempSync(join(tmpdir(), "gate-cwd-"));
  const root = join(base, "brand theme");
  const other = join(base, "other repo");
  gitRepo(root, "https://github.com/acme/theme.git");
  gitRepo(other, "git@github.com:acme/other-tool.git");
  mkdirSync(join(root, "sub", "dir"), { recursive: true });
  return { base, root, other };
}

test("rule 4: command -v names git, it does not run it", () => {
  assert.equal(isGitPush("command -v git push"), false);
  assert.equal(isGitPush("command -V git push"), false);
  assert.equal(isGitPush("command -p git push"), true);
});

test("rule 4: a comment cannot hide a step from the other-repo exemption", () => {
  const { root, other } = twoRepos();
  for (const cmd of [
    `echo hi # ; cd "${fwd(other)}"\ngit push`,
    `true && echo x #&& cd "${fwd(other)}"\ngit push`,
    `cd "${fwd(other)}" #\ngit push`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
});

test("rule 4: only plain cd and git steps can earn the other-repo exemption", () => {
  const { root, other } = twoRepos();
  const O = fwd(other);
  const R = fwd(root);
  for (const cmd of [
    `cd "${O}"; command cd "${R}"; git push`,
    `cd "${O}"; builtin cd "${R}"; git push`,
    `cd "${O}"; { cd "${R}"; }; git push`,
    `cd "${O}"; if true; then cd "${R}"; fi; git push`,
    `cd "${O}"; if cd "${R}"; then true; fi; git push`,
    `cd "${O}"; ! cd "${R}"; git push`,
    `cd "${O}"; time cd "${R}"; git push`,
    `cd "${O}"; while cd "${R}"; do break; done; git push`,
    `cd "${O}"; f() { cd "${R}"; }; f; git push`,
    `cd "${O}" && printf 'gitdir: %s' "${R}/.git" > .git && git push`,
    `cd "${O}" && echo ok && git push`,
    `cd "${O}" && git -c core.worktree="${R}" push`,
    `cd "${O}" && git config remote.origin.url x && git push`,
    `cd "${O}" && SKIP_QA=1 git push`,
    `cd "${O}" && git push 2>&1 | tail -5`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
});

test("rule 4: environment set by an earlier step cannot move the push", () => {
  const { root, other } = twoRepos();
  const O = fwd(other);
  const R = fwd(root);
  for (const cmd of [
    `cd "${O}" && export GIT_DIR="${R}/.git" && git push`,
    `cd "${O}" && export GIT_WORK_TREE="${R}" GIT_DIR="${R}/.git" && git push`,
    `cd "${O}" && declare -x GIT_DIR="${R}/.git" && git push`,
    `cd "${O}" && typeset -x GIT_DIR="${R}/.git" && git push`,
    `cd "${O}"; set -a; GIT_DIR="${R}/.git"; git push`,
    `cd "${O}"; shopt -s expand_aliases; alias git='git -C "${R}"'; git push`,
    `cd "${O}" && unset HOME && git push`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
});

test("rule 4: a bare relative cd may follow CDPATH, so it is not trusted", () => {
  const { base, root, other } = twoRepos();
  mkdirSync(join(other, "brand theme"));
  for (const cmd of [
    `cd "${fwd(other)}" && export CDPATH="${fwd(base)}" && cd "brand theme" && git push`,
    `cd "${fwd(other)}" && cd "brand theme" && git push`,
    `cd "${fwd(other)}" && CDPATH="${fwd(base)}" cd "brand theme" && git push`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
});

test("rule 4: a copy of the project in another folder is not another repo", () => {
  const { base, root, other } = twoRepos();
  const sameRemote = join(base, "theme copy");
  gitRepo(sameRemote, "git@github.com:Acme/theme");
  const localClone = join(base, "theme clone");
  git(base, "clone", "-q", root, localClone);
  const o = { root, cwd: root };
  for (const dir of [sameRemote, localClone]) {
    assert.equal(outside(`cd "${fwd(dir)}" && git push`, o), false, dir);
    assert.equal(outside(`git -C "${fwd(dir)}" push origin x`, o), false, dir);
  }
  for (const cmd of [
    `cd "${fwd(other)}" && git push "${fwd(root)}" HEAD:x`,
    `cd "${fwd(other)}" && git push --repo="${fwd(root)}"`,
    `cd "${fwd(other)}" && git push https://github.com/acme/theme HEAD:x`,
  ]) assert.equal(outside(cmd, o), false, cmd);
  const noRemote = join(base, "plain folder");
  mkdirSync(noRemote);
  assert.equal(outside(`cd "${fwd(noRemote)}" && git push`, o), false, "no repo, so no config to compare");
});

test("rule 4: a push made in another repo is not gated by this project's qa", () => {
  const { root, other } = twoRepos();
  const o = { root, cwd: root };
  for (const cmd of [
    `cd "${fwd(other)}" && git push -u origin x`,
    `cd '${fwd(other)}' && git push`,
    `cd "${fwd(other)}"; git push origin x`,
    `cd ../"other repo" && git push`,
    `cd .. && cd ./other\\ repo && git push`,
    `cd "${fwd(other)}"\ngit status\ngit push origin x`,
    `git -C "${fwd(other)}" push origin x`,
    `git -C .. -C "other repo" push`,
  ]) assert.equal(outside(cmd, o), true, cmd);
  assert.equal(outside("git push", { root, cwd: other }), true, "session already in the other repo");
  assert.equal(outside(`cd "${fwd(other)}" && git push`, { root }), true, "absolute path, no cwd");
  assert.equal(outside(`git --no-pager -C "${fwd(other)}" push`, { root }), true, "absolute -C, no cwd");
});

test("rule 4: a push inside the project, or in a directory that cannot be placed, stays gated", () => {
  const { base, root, other } = twoRepos();
  const o = { root, cwd: root };
  for (const cmd of [
    "git push",
    "cd sub/dir && git push",
    `cd "${fwd(join(root, "sub", "dir"))}" && git push origin x`,
    "git -C sub push",
    `cd "${fwd(other)}" && cd "${fwd(root)}" && git push`,
    `git -C "${fwd(other)}" push && git push`,
    `(cd "${fwd(other)}") && git push`,
    `cd "${fwd(other)}" || git push`,
    'cd "$OTHER_REPO" && git push',
    "cd ~/$REPO && git push",
    "cd - && git push",
    `cd "${fwd(join(base, "missing"))}" && git push`,
    `git --git-dir="${fwd(other)}/.git" push`,
    `GIT_DIR="${fwd(other)}/.git" git push`,
    `env -C "${fwd(other)}" git push`,
    `bash -c "cd '${fwd(other)}' && git push"`,
    `cd "${fwd(other)}" && git status`,
  ]) assert.equal(outside(cmd, o), false, cmd);
  assert.equal(outside("cd .. && git push", o), false, "a folder holding the project");
  const mono = mkdtempSync(join(tmpdir(), "gate-mono-"));
  mkdirSync(join(mono, ".git"));
  mkdirSync(join(mono, "theme"));
  mkdirSync(join(mono, "docs"));
  assert.equal(outside("cd ../docs && git push", { root: join(mono, "theme"), cwd: join(mono, "theme") }), false, "same repo as the project");
  assert.equal(outside("git push", { root }), false, "no cwd: a plain push cannot be placed");
  assert.equal(outside('cd "../other repo" && git push', { root }), false, "no cwd: a relative cd cannot be placed");
  assert.equal(outside('git -C "../other repo" push', { root }), false, "no cwd: a relative -C cannot be placed");
});

test("rule 4: a repo whose config rewrites URLs (insteadOf) cannot be compared, so stays gated", () => {
  const { base, root, other } = twoRepos();
  const o = { root, cwd: root };
  assert.equal(outside(`cd "${fwd(other)}" && git push`, o), true, "control: plain other repo");
  const alias = join(base, "alias repo");
  gitRepo(alias, "gh:acme/theme");
  git(alias, "config", "url.https://github.com/.insteadOf", "gh:");
  assert.equal(outside(`cd "${fwd(alias)}" && git push`, o), false, "insteadOf turns gh: into the project's remote");
  const pushAlias = join(base, "push alias repo");
  gitRepo(pushAlias, "git@github.com:acme/other-tool.git");
  git(pushAlias, "config", "url.https://github.com/acme/theme.pushInsteadOf", "git@github.com:acme/other-tool");
  assert.equal(outside(`git -C "${fwd(pushAlias)}" push`, o), false, "pushInsteadOf");
});

test("rule 4: a worktree of the project's own repo outside the root is the same repo, so stays gated", () => {
  const base = mkdtempSync(join(tmpdir(), "gate-wt-"));
  const root = join(base, "brand theme");
  const worktree = join(base, "brand hotfix");
  const other = join(base, "other repo");
  mkdirSync(root);
  mkdirSync(other);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  for (const dir of [root, other]) {
    execFileSync("git", ["init", "-q"], { cwd: dir, env, stdio: "pipe" });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir, env, stdio: "pipe" });
  }
  execFileSync("git", ["worktree", "add", "-q", "-b", "hotfix", worktree], { cwd: root, env, stdio: "pipe" });
  const o = { root, cwd: root };
  for (const cmd of [
    `cd "${fwd(worktree)}" && git push -u origin hotfix`,
    `git -C "${fwd(worktree)}" push`,
  ]) assert.equal(outside(cmd, o), false, cmd);
  assert.equal(outside("git push", { root, cwd: worktree }), false, "session in the worktree");
  assert.equal(outside("git push", { root: worktree, cwd: root }), false, "project is the worktree, push from the main checkout");
  assert.equal(outside(`cd "${fwd(other)}" && git push`, o), true, "a separate repo is still outside");
  rmSync(join(worktree, ".git"));
  writeFileSync(join(worktree, ".git"), "not a gitdir line\n");
  assert.equal(outside(`cd "${fwd(worktree)}" && git push`, o), false, "an unreadable .git file stays gated");
});

test("rule 4: a Git Bash drive path (/c/...) is read as that drive", { skip: process.platform !== "win32" }, () => {
  const { root, other } = twoRepos();
  const bash = fwd(other).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  assert.equal(outside(`cd "${bash}" && git push`, { root, cwd: root }), true, bash);
});

test("rule 4 hook: a push in another repo goes through without running this project's qa", () => {
  const { other } = twoRepos();
  const gate = fileURLToPath(new URL("../scripts/qa/ship-gate.mjs", import.meta.url));
  const payload = { cwd: dirname(dirname(gate)), tool_input: { command: `cd "${fwd(other)}" && git push -u origin x` } };
  const r = spawnSync(process.execPath, [gate], { input: JSON.stringify(payload), env: GIT_ENV, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /"deny"/);
  assert.match(r.stdout, /outside this project/);
});

test("rule 4: a GIT_DIR or GIT_WORK_TREE in the gate's environment keeps every push gated", () => {
  const { root, other } = twoRepos();
  const cmd = `cd "${fwd(other)}" && git push`;
  assert.equal(outside(cmd, { root, cwd: root }), true, cmd);
  assert.equal(outside(cmd, { root, cwd: root, env: { GIT_DIR: join(root, ".git") } }), false, "GIT_DIR");
  assert.equal(outside(cmd, { root, cwd: root, env: { GIT_WORK_TREE: root } }), false, "GIT_WORK_TREE");
});

const GREEN = [{ name: "theme-check", conclusion: "SUCCESS" }];
const REVIEWED = "Code review: /code-review high, 2 findings, 2 fixed.";
const LOOKED_AT = "Preview: https://acme.myshopify.com/?preview_theme_id=123456789\nChecked at 375px and 1440px.";

test("rule 1: publishing a theme is blocked, however it is spelled", () => {
  for (const cmd of [
    "shopify theme publish",
    "shopify theme push --live",
    "shopify theme push --allow-live --store acme",
    "npx shopify theme delete -t 123",
    "cd theme && shopify theme publish --store acme",
  ]) {
    assert.equal(isPublish(cmd), true, cmd);
  }
});

test("rule 1: the short flags and --publish are live too", () => {
  // Until 1.10.0 all of these went straight through: -l is --live, -a is --allow-live, and
  // -p / --publish publishes the theme it just pushed.
  for (const cmd of [
    "shopify theme push -l",
    "shopify theme push --store acme -a",
    "shopify theme push --theme 123 --publish",
    "shopify theme push -t 123 -p",
    "shopify theme push -nl",
    "shopify theme dev --store acme -a",
    "npx shopify theme push --only snippets/x.liquid -l",
    "shopify theme push --store x --theme 1 \\\n  -a",
    "shopify theme push --store x \\\n  --theme 1 \\\n  --publish",
  ]) assert.equal(isPublish(cmd), true, cmd);
});

test("rule 1: an environment that turns on live in shopify.theme.toml is live", () => {
  const root = mkdtempSync(join(tmpdir(), "gate-toml-"));
  writeFileSync(join(root, "shopify.theme.toml"), '[environments.production]\nstore = "acme"\nlive = true\n');
  assert.equal(isPublish("shopify theme push -e production", { root }), true);
  assert.equal(isPublish("shopify theme push --environment production", { root }), true);
  const quiet = mkdtempSync(join(tmpdir(), "gate-toml-"));
  writeFileSync(join(quiet, "shopify.theme.toml"), '[environments.staging]\nstore = "acme"\ntheme = "123"\n');
  assert.equal(isPublish("shopify theme push -e staging", { root: quiet }), false);
});

test("live pull: a pull from live, and nothing else live, may run", () => {
  for (const cmd of [
    "shopify theme pull --live",
    "shopify theme pull --store acme --live",
    "shopify theme pull -l --store acme",
    "shopify theme pull --live --path /tmp/live-copy",
    "git stash && shopify theme pull --live --store acme && git stash pop",
  ]) {
    assert.equal(isPublish(cmd), true, cmd); // still goes through the clean-tree check
    assert.equal(isLivePullOnly(cmd), true, cmd);
  }
});

test("live pull: anything that writes to live in the same command is not a pull", () => {
  for (const cmd of [
    "shopify theme pull --live && shopify theme push --live",
    "shopify theme pull --live; shopify theme publish -t 1",
    "shopify theme pull --live --allow-live",
    "shopify theme pull --live && shopify theme push -a",
    "shopify theme pull --live $(shopify theme delete -t 1)",
    "shopify theme push --live",
    "echo --live",
  ]) assert.equal(isLivePullOnly(cmd), false, cmd);
});

test("an escaped backslash at a line end is not a continuation", () => {
  assert.equal(isLivePullOnly("echo foo \\\\\nshopify theme pull --live"), true);
  assert.equal(isPublish("echo done \\\\\nshopify theme push --unpublished"), false);
});

test("live pull: uncommitted theme work blocks it, a clean tree does not", () => {
  assert.deepEqual(themeFoldersDirty({ status: () => "" }).files, []);
  assert.deepEqual(themeFoldersDirty({ status: () => " M sections/header.liquid\n?? snippets/new.liquid\n" }).files, ["sections/header.liquid", "snippets/new.liquid"]);
  assert.ok(themeFoldersDirty({ status: () => { throw new Error("not a git repository"); } }).error);
});

test("rule 1: the safe theme commands stay allowed", () => {
  for (const cmd of [
    "shopify theme push --unpublished",
    "shopify theme share",
    "shopify theme pull --store acme",
    "shopify theme check",
    "shopify theme list --store acme",
    "shopify theme dev --store acme",
  ]) {
    assert.equal(isPublish(cmd), false, cmd);
  }
});

test("rule 1: quoting the command in a heredoc is not invoking it", () => {
  const cmd = [
    "gh pr create -F - <<'EOF'",
    "Nobody may run shopify theme publish against a client store.",
    "EOF",
  ].join("\n");
  assert.equal(isPublish(cmd), false);
});

test("rule 1: a heredoc fed to a shell really does execute, so it stays checked", () => {
  const cmd = ["bash <<'EOF'", "shopify theme publish", "EOF"].join("\n");
  assert.equal(isPublish(cmd), true);
});

test("rule 2: a bare theme push would carry the merchant's files", () => {
  assert.equal(pushesMerchantFiles("shopify theme push --unpublished", { root: "/nonexistent" }), true);
});

test("rule 2: scoped, ignored or .shopifyignore'd pushes are fine", () => {
  assert.equal(
    pushesMerchantFiles("shopify theme push --only sections/hero.liquid", { root: "/nonexistent" }),
    false,
  );
  assert.equal(
    pushesMerchantFiles("shopify theme push --ignore config/settings_data.json", { root: "/nonexistent" }),
    false,
  );
});

test("rule 2: a command that is not a theme push is not this rule's business", () => {
  assert.equal(pushesMerchantFiles("git push origin HEAD", { root: "/nonexistent" }), false);
});

test("rule 3: no changed files is not a pass", () => {
  assert.equal(mergeVerdict({ files: [], body: REVIEWED, checks: GREEN }).allow, false);
});

test("rule 3: a visible change needs a preview link", () => {
  const v = mergeVerdict({
    files: ["sections/hero.liquid"],
    body: `Checked at 375px and 1440px.\n${REVIEWED}`,
    checks: GREEN,
  });
  assert.equal(v.allow, false);
  assert.match(v.reason, /links no preview/);
});

test("rule 3: a visible change needs a narrow width and a wide one", () => {
  const onlyWide = mergeVerdict({
    files: ["sections/hero.liquid"],
    body: `Preview: https://acme.myshopify.com/?preview_theme_id=1\nChecked at 1440px.\n${REVIEWED}`,
    checks: GREEN,
  });
  assert.equal(onlyWide.allow, false);
  assert.match(onlyWide.reason, /only 1440px/);
});

test("rule 3: a change nothing renders skips the looking rules", () => {
  assert.equal(
    mergeVerdict({ files: ["scripts/qa/a-new-guard.mjs"], body: REVIEWED, checks: GREEN }).allow,
    true,
  );
});

test("rule 3: a check still running is not green", () => {
  const v = mergeVerdict({
    files: ["scripts/qa/a-new-guard.mjs"],
    body: REVIEWED,
    checks: [{ name: "lighthouse", status: "IN_PROGRESS" }],
  });
  assert.equal(v.allow, false);
  assert.match(v.reason, /not all green/);
});

test("rule 3: no code review line, no merge", () => {
  const v = mergeVerdict({
    files: ["scripts/qa/a-new-guard.mjs"],
    body: "Fixes the thing.",
    checks: GREEN,
  });
  assert.equal(v.allow, false);
  assert.match(v.reason, /code review/i);
});

test("rule 3: a fully evidenced PR merges", () => {
  assert.equal(
    mergeVerdict({
      files: ["sections/hero.liquid", "assets/hero.css"],
      body: `${LOOKED_AT}\n\n${REVIEWED}`,
      checks: GREEN,
    }).allow,
    true,
  );
});

test("the code review line is a record, not a passing mention", () => {
  assert.equal(codeReviewRecorded("Code review: /code-review high, 0 findings."), true);
  assert.equal(codeReviewRecorded("- **Code review:** `/code-review max`, 1 fixed"), true);
  assert.equal(codeReviewRecorded("I should probably run /code-review on this"), false);
  assert.equal(codeReviewRecorded("Code review: /code-review low"), false);
});

test("a CSS pixel value is not a viewport", () => {
  assert.deepEqual([...verifiedWidths("padding: 24px; checked at 375px")], [375]);
});

test("a preview link is recognised in its usual shapes", () => {
  assert.equal(previewLinked("https://acme.myshopify.com/?preview_theme_id=12345"), true);
  assert.equal(previewLinked("https://acme.shopifypreview.com/"), true);
  assert.equal(previewLinked("I looked at it locally"), false);
});

test("the PR number is read from the command", () => {
  assert.deepEqual(mergeTargets("gh pr merge 41 --squash"), ["41"]);
  assert.deepEqual(mergeTargets("gh pr merge --squash 41"), ["41"]);
});

test("a repo with no qa script has no checks, and that is not a pass", async () => {
  const { hasQaScript } = await import("../scripts/qa/ship-gate.mjs");
  assert.equal(hasQaScript({ root: "/nonexistent" }), false);
});

test("rule 2a: editor JSON never goes out through a direct push", () => {
  assert.equal(pushesEditorFilesDirectly("shopify theme push --theme 1 --only templates/index.json"), true);
  assert.equal(pushesEditorFilesDirectly("shopify theme push --theme 1 --only 'sections/*.json'"), true);
  assert.equal(pushesEditorFilesDirectly("cd /tmp/x && shopify theme push --theme 1 --nodelete --path ."), true);
  assert.equal(pushesEditorFilesDirectly("shopify theme push --theme 1 --only assets/acme.css"), false);
  assert.equal(pushesEditorFilesDirectly("npm run deploy -- --with-json"), false);
});
