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
  fromPowerShell,
} from "../scripts/qa/ship-gate.mjs";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    "SKIP_QA=1 npm run deploy && git push",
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
    "SKIP_QA=0 SKIP_QA=1 git push",
    "env -i SKIP_QA=1 git push",
  ]) assert.equal(skipsQa(cmd), true, cmd);
  for (const cmd of [
    "env FOO=1 git push",
    "env SKIP_QA=0 git push",
    "command git push",
    "env SKIP_QA=1 git fetch && git push",
    "env SKIP_QA=1 git push origin a && sudo git push origin b",
    "SKIP_QA=1 SKIP_QA=0 git push",
    "SKIP_QA=1 env -i git push",
    "SKIP_QA=1 env -u SKIP_QA git push",
    "SKIP_QA=1 sudo git push",
  ]) assert.equal(skipsQa(cmd), false, cmd);
});

test("rule 4: export SKIP_QA=1 earlier in the same shell skips the checks for the pushes after it", () => {
  for (const cmd of [
    "export SKIP_QA=1 && git push -u origin hotfix/x",
    "export SKIP_QA=1; git push",
    "export SKIP_QA=1\ngit push origin HEAD",
    'cd "/Users/a/Client Themes/acme" && export SKIP_QA=1 && git push origin a && git push origin b',
    "export SKIP_QA=1 && git push 2>&1 | tail -5",
  ]) assert.equal(skipsQa(cmd), true, cmd);
  for (const cmd of [
    "SKIP_QA=1; git push",
    "export SKIP_QA=0 && git push",
    "git push origin a && export SKIP_QA=1 && git push origin b",
    "export SKIP_QA=1 && unset SKIP_QA && git push",
    "export SKIP_QA=1 && SKIP_QA=0 git push",
    "(export SKIP_QA=1) && git push",
    "export SKIP_QA=1 | cat && git push",
    "export SKIP_QA=1 & git push",
    "echo $(export SKIP_QA=1) && git push",
    "export SKIP_QA=1 && env -i git push",
    "export SKIP_QA=1 && sudo git push",
    'echo "export SKIP_QA=1" && git push',
    "cd /nope && export SKIP_QA=1; git push",
    "cd x && export SKIP_QA=1 && git status || git push",
    'echo "a && export SKIP_QA=1 && b" && env X=1 true && git push',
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
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
  // The comment ends at the newline: the cd before it runs, so the push is in the other repo.
  assert.equal(outside(`cd "${fwd(other)}" #\ngit push`, { root, cwd: root }), true);
});

test("rule 4: a step that can move the shell or the repo keeps the push gated", () => {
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
    `cd "${O}" && git -c core.worktree="${R}" push`,
    `cd "${O}" && git config remote.origin.url x && git push`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), false, cmd);
  // 14 Dec 2026: the shape list is gone. A step that cannot move the shell or the repo (an echo, an
  // environment prefix on the push) no longer keeps another repo's push on this project's qa.
  for (const cmd of [`cd "${O}" && echo ok && git push`, `cd "${O}" && SKIP_QA=1 git push`]) {
    assert.equal(outside(cmd, { root, cwd: root }), true, cmd);
  }
});

test("rule 4: a push's output may go anywhere, but not into a shell", () => {
  // 7 Dec 2026: `cd "/d/.../worker" && git push origin master feat/x 2>&1 | tail -8 && git status -sb
  // | head -1` from a theme session was denied with the theme's qa failures. The pipe and the
  // redirect, not the /d/ path, kept it out of the other-repo exemption.
  const { root, other } = twoRepos();
  const O = fwd(other);
  const R = fwd(root);
  const o = { root, cwd: root };
  for (const cmd of [
    `cd "${O}" && git push origin master feat/image-fill 2>&1 | tail -8 && git status -sb | head -1`,
    `cd "${O}" && git push 2>&1 | tail -5`,
    `cd "${O}" && git push 2>&1`,
    `cd "${O}" && git push | head -n 3`,
    `cd "${O}"; git push origin x 2>&1 | tail -n5`,
    `git -C "${O}" push origin x 2>&1 | tail -8`,
    // Where git's output goes cannot change the repo it pushes (14 Dec 2026: no output shape list).
    `cd "${O}" && git push | tee out.txt`,
    `cd "${O}" && git push > out.txt`,
    `cd "${O}" && git push 2>&1 > out.txt`,
    `cd "${O}" && git push 2>&1 | tail -n $N`,
    `cd "${O}" && git push 2>&1 | tail -f`,
    `cd "${O}" && git push |& tail -5`,
    `cd "${O}" && git push 3>&1 | tail -5`,
  ]) assert.equal(outside(cmd, o), true, cmd);
  for (const cmd of [
    `cd "${O}" 2>&1 | tail -1 && git push`,
    `cd "${O}" | tail -1 && git push`,
    `cd "${O}" && git push 2>&1 | tail -5 | sh`,
    `cd "${O}" && git push 2>&1 | sh`,
    `cd "${O}" && git push 2>&1 | tail -5 || git push`,
    `cd "${O}" && git push 2>&1 | tail -5 & git push`,
    `cd "${O}" && git status | cd "${R}" && git push`,
    `cd "${O}" && git push 2>&1 | tail -5 && cd "${R}" && git push 2>&1 | tail -5`,
    "git push 2>&1 | tail -8",
    "cd sub/dir && git push 2>&1 | tail -8",
  ]) assert.equal(outside(cmd, o), false, cmd);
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

test("rule 4: every Windows spelling of another repo's folder counts, with the usual output filter", { skip: process.platform !== "win32" }, () => {
  const { root, other } = twoRepos();
  const forms = (p) => [fwd(p).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`), fwd(p), p.replace(/\//g, "\\")];
  const tail = " origin x 2>&1 | tail -8 && git status -sb | head -1";
  const o = { root, cwd: root };
  for (const dir of forms(other)) {
    assert.equal(outside(`cd "${dir}" && git push${tail}`, o), true, `cd ${dir}`);
    assert.equal(outside(`git -C "${dir}" push${tail}`, o), true, `git -C ${dir}`);
    assert.equal(outside(`git push${tail}`, { root, cwd: dir }), true, `session in ${dir}`);
  }
  for (const dir of [...forms(root), ...forms(join(root, "sub", "dir"))]) {
    assert.equal(outside(`cd "${dir}" && git push${tail}`, o), false, `cd ${dir}`);
    assert.equal(outside(`git -C "${dir}" push${tail}`, o), false, `git -C ${dir}`);
  }
});

test("rule 4 hook: a push in another repo goes through without running this project's qa", () => {
  const { other } = twoRepos();
  const gate = fileURLToPath(new URL("../scripts/qa/ship-gate.mjs", import.meta.url));
  const payload = { cwd: dirname(dirname(gate)), tool_input: { command: `cd "${fwd(other)}" && git push -u origin x` } };
  const r = spawnSync(process.execPath, [gate], { input: JSON.stringify(payload), env: GIT_ENV, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /"deny"/);
  assert.match(r.stdout, /outside this project/);
  const piped = { ...payload, tool_input: { command: `cd "${fwd(other)}" && git push origin master feat/x 2>&1 | tail -8 && git status -sb | head -1` } };
  const p = spawnSync(process.execPath, [gate], { input: JSON.stringify(piped), env: GIT_ENV, encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr);
  assert.doesNotMatch(p.stdout, /"deny"/);
  assert.match(p.stdout, /outside this project/);
});

test("rule 4 hook: SKIP_QA=1 set on the push command skips a failing qa without the gate's own environment", () => {
  const root = mkdtempSync(join(tmpdir(), "gate-skip-"));
  gitRepo(root, "https://github.com/acme/theme.git");
  const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
  for (const f of ["qa/ship-gate.mjs", "dev-store.mjs", "platform.mjs", "push-target.mjs", "shell-parse.mjs"]) cpSync(join(scripts, f), join(root, "scripts", f));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { qa: "node -e \"process.exit(1)\"" } }));
  const env = { ...GIT_ENV };
  delete env.SKIP_QA;
  const hook = (command) => spawnSync(process.execPath, [join(root, "scripts", "qa", "ship-gate.mjs")], { input: JSON.stringify({ cwd: root, tool_input: { command } }), env, encoding: "utf8" });
  for (const cmd of ["git push -u origin hotfix/x", "SKIP_QA=0 git push", "SKIP_QA=1 npm run deploy && git push"]) {
    const r = hook(cmd);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"deny"/, cmd);
  }
  for (const cmd of ["SKIP_QA=1 git push -u origin hotfix/x", `cd "${fwd(root)}" && SKIP_QA=1 git push`, "export SKIP_QA=1 && git push", "env SKIP_QA=1 git push"]) {
    const r = hook(cmd);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /"deny"/, cmd);
    assert.match(r.stdout, /Pre-push checks SKIPPED \(SKIP_QA=1\)/, cmd);
  }
  rmSync(root, { recursive: true, force: true });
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

test("rule 1: a live command inside text grep, echo, a commit message or a PR body reads is data", () => {
  // 2 Dec 2026: a grep of DEVOTE-KIT.md for the live pull was refused as a publish.
  for (const cmd of [
    'grep -n "shopify theme pull --live" DEVOTE-KIT.md',
    "grep -rn 'shopify theme publish' DEVOTE-KIT.md scripts | head -5",
    'grep -c "theme push --live" DEVOTE-KIT.md && echo done',
    'grep -rn "shopify theme pull --live" . 2>&1 | head -20',
    'rg -n "shopify theme push -l" scripts',
    'echo "never run shopify theme publish"',
    "printf '%s\\n' 'shopify theme push --allow-live'",
    'git commit -m "docs: shopify theme pull --live is the Live Sync"',
    'git log --oneline --grep "theme publish"',
    'gh pr create --title "Gate" --body "a grep for shopify theme pull --live is not a pull"',
  ]) {
    assert.equal(isPublish(cmd), false, cmd);
    assert.equal(isLivePullOnly(cmd), false, cmd);
  }
});

test("rule 1: quoting bash still runs keeps a publish or a live push gated", () => {
  for (const cmd of [
    'sh -c "shopify theme publish --theme 1"',
    "bash -c 'shopify theme push --live'",
    "bash -c 'cd x;shopify theme publish'",
    'zsh -c "shopify theme push -l"',
    'eval "shopify theme publish"',
    '"shopify" theme publish',
    "shopify theme 'publish'",
    'shopify theme push "--live"',
    "shopify theme push '-l'",
    'shopify theme push --only "a b.liquid" -l',
    "s\\hopify theme publish",
    'grep "$(shopify theme publish)" notes.md',
    'grep "`shopify theme publish`" notes.md',
    'grep -n "x" f; shopify theme publish',
    'grep "a" f && "shopify" theme push --live',
    'echo "shopify theme publish" | sh',
    "echo 'shopify theme push --live' | bash -s",
    'echo "shopify theme publish" | /bin/sh',
    'echo "shopify theme publish" > x.sh; . ./x.sh',
    "echo $'\\'' ; shopify theme publish ; echo $'\\''",
    "echo $'\\'' ; shopify theme push --live ; echo $'\\''",
    "echo x # '\nshopify theme publish\necho '",
    'grep a f # "\nshopify theme publish\necho "',
    "git commit -m wip # '\nshopify theme push --live\n# '",
    'echo "shopify theme publish" > /tmp/p && chmod +x /tmp/p && /tmp/p',
    'echo "shopify theme publish" | tee x.sh; ./x.sh',
    'echo "shopify theme publish" | while read l; do $l; done',
    'echo "shopify theme publish" | py',
    'echo "shopify theme publish" | lua -',
    "echo \"shopify theme publish\" | awk 'BEGIN{while((getline l)>0) system(l)}'",
    "echo 'shopify theme publish' > r.sh && make -f r.sh",
    'echo "shopify theme publish" | head -1 | ash',
    '{ true; echo "shopify theme publish"; } | ash',
    'if true; then echo "shopify theme publish"; fi | ash',
    'shopt -s expand_aliases; alias grep=ash; grep "shopify theme publish"',
    'echo "shopify theme publish" | $SHELL',
    '$(echo "shopify theme publish")',
    'x=1; `echo "shopify theme publish"`',
    'printf "shopify theme publish" | xargs -0 sh -c',
    'git -c alias.p="!shopify theme publish" p',
    "git -c alias.p='!shopify theme publish' p",
    "node -e \"require('child_process').execSync('shopify theme publish')\"",
    'sudo sh -c "shopify theme publish"',
    'rg --pre "shopify theme publish" x .',
  ]) {
    assert.equal(isPublish(cmd), true, cmd);
    assert.equal(isLivePullOnly(cmd), false, cmd);
  }
});

test("rule 1: the live pull rules read quoted words the way bash runs them", () => {
  for (const cmd of [
    'shopify theme pull --store "acme" --live',
    'shopify theme pull "--live"',
  ]) assert.equal(isLivePullOnly(cmd), true, cmd);
  for (const cmd of [
    'shopify theme pull --live && "shopify" theme push --live',
    'shopify theme pull --live; sh -c "shopify theme publish"',
    "shopify theme pull --live '--allow-live'",
    "shopify theme pull --live; echo $'\\'' ; shopify theme push --live ; echo $'\\''",
    // Text only counts as data when the whole command only reads text.
    'grep -n "shopify theme publish" DEVOTE-KIT.md && shopify theme pull --live',
  ]) assert.equal(isLivePullOnly(cmd), false, cmd);
});

test("rule 1 hook: a grep for the live pull goes through, a quoted publish run by a shell does not", () => {
  const gate = fileURLToPath(new URL("../scripts/qa/ship-gate.mjs", import.meta.url));
  const hook = (command) => spawnSync(process.execPath, [gate], { input: JSON.stringify({ tool_input: { command } }), env: GIT_ENV, encoding: "utf8" });
  const grep = hook('grep -n "shopify theme pull --live" DEVOTE-KIT.md');
  assert.equal(grep.status, 0, grep.stderr);
  assert.doesNotMatch(grep.stdout, /"deny"/);
  for (const cmd of ['sh -c "shopify theme publish --theme 1"', '"shopify" theme push --live']) {
    const r = hook(cmd);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"deny"/, cmd);
  }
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

// Dec 2026: on Windows Claude Code also has a PowerShell tool, and the gate was wired on Bash only, so
// a publish, a live push or an approval sent through PowerShell met no rule at all.
const gatePath = fileURLToPath(new URL("../scripts/qa/ship-gate.mjs", import.meta.url));
const runGate = (tool_name, tool_input, env = GIT_ENV) =>
  spawnSync(process.execPath, [gatePath], { input: JSON.stringify({ tool_name, tool_input }), env, encoding: "utf8" });

test("PowerShell: the gate is wired on the PowerShell tool wherever it is wired on Bash", () => {
  const kit = fileURLToPath(new URL("../", import.meta.url));
  const tools = (entry) => String(entry.matcher).split("|");
  const example = join(kit, ".claude", "settings.json.example");
  if (existsSync(example)) {
    const pre = JSON.parse(readFileSync(example, "utf8")).hooks.PreToolUse;
    const gated = pre.filter((e) => JSON.stringify(e).includes("ship-gate.mjs")).flatMap(tools);
    assert.ok(gated.includes("Bash") && gated.includes("PowerShell"), gated.join(","));
  }
  const plugin = join(kit, "hooks", "hooks.json");
  if (existsSync(plugin)) {
    const pre = JSON.parse(readFileSync(plugin, "utf8")).hooks.PreToolUse;
    const required = pre.filter((e) => JSON.stringify(e).includes("kit-required")).flatMap(tools);
    assert.ok(required.includes("Bash") && required.includes("PowerShell"), required.join(","));
  }
});

test("PowerShell hook: a publish, a live push, an approval or a check record is denied in PowerShell's own spellings", () => {
  for (const command of [
    "Write-Output 'x'; shopify theme publish --theme 1",
    "shopify theme push --live",
    "SHOPIFY theme push --live",
    "SHOPIFY.CMD theme publish --theme 1",
    "shopify.cmd theme push -l",
    "& shopify theme publish --theme 1",
    "{shopify theme publish --theme 1}",
    'echo "x\\"; shopify theme push --live; echo "\\"',
    "npm run approve -- --by A",
    "node scripts\\approve.mjs --by A",
    "Set-Content .release-approval.json '{}'",
    "Copy-Item C:\\tmp\\home.png design\\visual-baseline\\home.png",
    "Get-Content x.json | Out-File .qa-pass.json",
  ]) {
    const r = runGate("PowerShell", { command });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"deny"/, command);
  }
});

test("PowerShell hook: text in PowerShell quotes is data, as it is in bash", () => {
  const fx = gateFixture({ shopifyignore: true });
  try {
    for (const command of [
      "git commit -m 'never shopify theme push --live'",
      "Select-String -Path DEVOTE-KIT.md -Pattern 'shopify theme publish'",
      "shopify theme push --unpublished --json",
    ]) {
      const r = fx.hook(command, { tool: "PowerShell" });
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /"deny"/, command);
    }
  } finally { fx.done(); }
});

test("PowerShell hook: $env:SKIP_QA='1' before a push skips a failing qa like the bash prefix", () => {
  const root = mkdtempSync(join(tmpdir(), "gate-ps-skip-"));
  gitRepo(root, "https://github.com/acme/theme.git");
  const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
  for (const f of ["qa/ship-gate.mjs", "dev-store.mjs", "platform.mjs", "push-target.mjs", "shell-parse.mjs"]) cpSync(join(scripts, f), join(root, "scripts", f));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { qa: "node -e \"process.exit(1)\"" } }));
  const env = { ...GIT_ENV };
  delete env.SKIP_QA;
  const hook = (command) => spawnSync(process.execPath, [join(root, "scripts", "qa", "ship-gate.mjs")], { input: JSON.stringify({ cwd: root, tool_name: "PowerShell", tool_input: { command } }), env, encoding: "utf8" });
  try {
    for (const cmd of ["git push -u origin hotfix/x", "$env:SKIP_QA='0'; git push", "$env:SKIP_QA='1'; Remove-Item Env:SKIP_QA; git push", "$env:SKIP_QA='1' | Out-Null; git push"]) {
      const r = hook(cmd);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /"deny"/, cmd);
    }
    for (const cmd of ["$env:SKIP_QA='1'; git push -u origin hotfix/x", '$env:SKIP_QA = "1"; git push', "$Env:SKIP_QA=1\ngit push", "$env:SKIP_QA='1'; & git push"]) {
      const r = hook(cmd);
      assert.equal(r.status, 0, r.stderr);
      assert.doesNotMatch(r.stdout, /"deny"/, cmd);
      assert.match(r.stdout, /Pre-push checks SKIPPED \(SKIP_QA=1\)/, cmd);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Dec 2026: `sed -n 40,52p scripts/qa-pass.mjs; grep -n codeHash scripts/approve.mjs` was denied as an
// approval. A step that only reads and prints makes no approval.
test("rule 5: a read-only step naming approve.mjs or the approval file makes no approval", () => {
  for (const cmd of [
    "sed -n 40,52p scripts/qa-pass.mjs; grep -n codeHash scripts/approve.mjs",
    "cat scripts/approve.mjs",
    "head -20 scripts/approve.mjs && tail -n 5 scripts/approve.mjs",
    "wc -l scripts/approve.mjs",
    "sed -n '1,40p' scripts/approve.mjs",
    "rg -n release-approval scripts/",
    "grep -rn 'npm run approve' DEVOTE-KIT.md | head -5",
    "diff scripts/approve.mjs ../kit/scripts/approve.mjs",
    "cat .release-approval.json",
  ]) assert.equal(makesApproval(cmd), false, cmd);
  for (const cmd of [
    "Get-Content scripts\\approve.mjs",
    "Select-String -Path scripts\\approve.mjs -Pattern codeHash",
    "gc .release-approval.json | Select-String by",
  ]) assert.equal(makesApproval(fromPowerShell(cmd)), false, cmd);
});

test("rule 5: running approve, or writing the approval through a reader, stays an approval", () => {
  for (const cmd of [
    "grep -n codeHash scripts/approve.mjs; node scripts/approve.mjs --by A",
    "grep -n x scripts/approve.mjs && npm run approve -- --by A",
    "cat scripts/approve.mjs > .release-approval.json",
    "grep x scripts/approve.mjs >> .release-approval.json",
    "cat x.json | tee .release-approval.json",
    "sed -i 's/a/b/' scripts/approve.mjs",
    "sed -n '1w .release-approval.json' scripts/approve.mjs",
    "cat scripts/approve.mjs | node --input-type=module - --by A",
    "grep -l x scripts/approve.mjs | xargs node",
    "node $(grep -l x scripts/approve.mjs) --by A",
    "rg --pre node x scripts/approve.mjs",
    "bash -c 'cat scripts/approve.mjs; node scripts/approve.mjs'",
  ]) assert.equal(makesApproval(cmd), true, cmd);
  for (const cmd of [
    "Get-Content scripts\\approve.mjs | node --input-type=module",
    "Get-Content x.json | Set-Content .release-approval.json",
    "Get-Content scripts\\approve.mjs | Invoke-Expression",
  ]) assert.equal(makesApproval(fromPowerShell(cmd)), true, cmd);
});

// Dec 2026: rules 5 and 6 read a Write or Edit path as given, so D:\repo\.qa-pass.json went through.
test("rules 5 and 6 hook: a Write or Edit on a Windows path with backslashes is read like a slash path", () => {
  for (const file_path of ["D:\\r\\.qa-pass.json", "D:\\r\\design\\visual-baseline\\home@390.png", "D:\\r\\.release-approval.json", "D:\\r\\design\\check-ledger.json"]) {
    for (const tool of ["Write", "Edit"]) {
      const r = runGate(tool, { file_path, content: "{}" });
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /"deny"/, `${tool} ${file_path}`);
    }
  }
  for (const file_path of ["D:\\r\\scripts\\approval.mjs", "D:\\r\\scripts\\qa-pass.mjs"]) {
    const r = runGate("Write", { file_path, content: "x" });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /"deny"/, file_path);
  }
});

// Review of the PowerShell change (Dec 2026): each of these went through the first version of it.
test("rule 5: sed with a second script, a script file or -i is no reader, and PowerShell ( ) runs what it holds", () => {
  for (const cmd of [
    "sed -n 1p -e '1w .release-approval.json' scripts/approve.mjs",
    "sed -n 1p -e '1e node scripts/approve.mjs --by A' x",
    "sed -n 1p -f scripts/approve.mjs x",
    "sed -n 1p -i scripts/approve.mjs",
    "grep x scripts/approve.mjs | sort --compress-program=sh -S 1",
    "grep x scripts/approve.mjs | sort -o copy.mjs",
  ]) assert.equal(makesApproval(cmd), true, cmd);
  for (const cmd of [
    "Get-Content (node scripts\\approve.mjs --by A)",
    "gc (npm run approve -- --by A)",
    "Get-Content @(node scripts\\approve.mjs)",
    "Get-Content scripts\\approve.mjs | ForEach-Object { node scripts\\approve.mjs }",
  ]) assert.equal(makesApproval(fromPowerShell(cmd)), true, cmd);
});

test("rule 5: the usual read-only shapes pass: a bare head, stderr folded in, PowerShell's Select-Object", () => {
  for (const cmd of [
    "grep -n x scripts/approve.mjs | head",
    "grep -n x scripts/approve.mjs 2>&1 | head -3",
    "cat scripts/approve.mjs 2>/dev/null",
  ]) assert.equal(makesApproval(cmd), false, cmd);
  for (const cmd of [
    "Get-Content scripts\\approve.mjs | Select-Object -First 5",
    "Get-Content scripts\\approve.mjs 2>$null",
  ]) assert.equal(makesApproval(fromPowerShell(cmd)), false, cmd);
});

test("PowerShell hook: rule 6 holds with code left in its case, .NET writers and the other copy cmdlets", () => {
  for (const command of [
    `node -e "require('fs').writeFileSync('.qa-pass.json','{}')"`,
    `node -e "import('./scripts/qa-pass.mjs').then(m=>m.writeQaPass())"`,
    "[IO.File]::WriteAllText('.qa-pass.json','{}')",
    "'{}' | sc .qa-pass.json",
    "Rename-Item x design\\visual-baseline\\a.png",
    "xcopy x design\\check-ledger.json",
    "iwr https://example.com/a.png -OutFile design\\visual-baseline\\a.png",
  ]) {
    const r = runGate("PowerShell", { command });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"deny"/, command);
  }
});

test("rule 1: a shopify named by its path is still shopify, in bash and PowerShell", () => {
  for (const cmd of ["./node_modules/.bin/shopify theme publish --theme 1", "/usr/local/bin/shopify theme delete --theme 1"]) {
    assert.equal(isPublish(cmd), true, cmd);
  }
  for (const command of [
    '& "C:\\Users\\x\\AppData\\Roaming\\npm\\shopify.cmd" theme publish --theme 1',
    ".\\node_modules\\.bin\\shopify.cmd theme delete --theme 1",
    ".\\node_modules\\.bin\\Shopify.cmd theme push -l",
  ]) {
    const r = runGate("PowerShell", { command });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"deny"/, command);
  }
});

test("rule 1: the word cmd or powershell in prose does not make a heredoc body run", () => {
  for (const cmd of [
    "git commit -F - <<'EOT'\nuse cmd or powershell, never shopify theme publish\nEOT",
    'grep -rn "shopify theme publish" docs/ && echo cmd',
  ]) assert.equal(isPublish(cmd), false, cmd);
});

const GATE_FILES = ["qa/ship-gate.mjs", "dev-store.mjs", "platform.mjs", "push-target.mjs", "shell-parse.mjs"];
/** A temp brand repo with its own copy of the gate, so a test never depends on this repo's .shopifyignore or qa. */
function gateFixture({ qaFails = true, shopifyignore = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gate-fixture-"));
  gitRepo(root, "https://github.com/acme/theme.git");
  const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
  for (const f of GATE_FILES) cpSync(join(scripts, f), join(root, "scripts", f));
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { qa: `node -e "process.exit(${qaFails ? 1 : 0})"` } }));
  if (shopifyignore) writeFileSync(join(root, ".shopifyignore"), "config/settings_data.json\ntemplates/*.json\n");
  const env = { ...GIT_ENV };
  delete env.SKIP_QA;
  const hook = (command, { tool = "Bash", cwd = root } = {}) => spawnSync(process.execPath, [join(root, "scripts", "qa", "ship-gate.mjs")], {
    input: JSON.stringify({ cwd, tool_name: tool, tool_input: { command } }), env, encoding: "utf8",
  });
  return { root, hook, done: () => rmSync(root, { recursive: true, force: true }) };
}
const denied = (r) => {
  assert.equal(r.status, 0, r.stderr);
  return /"deny"/.test(r.stdout);
};

// 14 Dec 2026 adversarial review: none of these was read as a push, so rule 4 never ran for them.
const MISSED_PUSHES = [
  "if x; then git push; fi",
  "(git push)",
  "{ git push; }",
  "time git push",
  "exec git push",
  "! git push",
  "timeout 60 git push",
  "nohup git push",
  "xargs git push",
  '"git" push',
  "/usr/bin/git push",
  "GIT push",
  "git -c alias.pp=push pp",
  'git commit -m "use <<EOF here"\ngit push',
  "cat <<<\"EOF\"\ngit push",
  'echo "$(git push)"',
  "sh -c 'git push origin main'",
  "while true; do git push; break; done",
  "sudo -E git push",
];

test("rule 4: a push behind a keyword, wrapper, subshell, group, quote, path or alias is a push", () => {
  for (const cmd of MISSED_PUSHES) assert.equal(isGitPush(cmd), true, cmd);
  for (const cmd of ["Start-Process git push", "Start-Process -FilePath git -ArgumentList 'push origin main'", "saps git push"]) {
    assert.equal(isGitPush(fromPowerShell(cmd), { shell: "powershell" }), true, cmd);
  }
});

test("review: a << that bash does not read as a heredoc hides no later line", () => {
  for (const first of ["echo $'\\'<<X'", "echo $((x<<y))", "(( n = x<<y ))", "let n=x<<y", 'echo $"a"<<X']) {
    assert.equal(isPublish(`${first}\nshopify theme push --live`), true, first);
    assert.equal(makesApproval(`${first}\nnpm run approve -- --by A`), true, first);
  }
  for (const cmd of ["cmd /c git push", "Start-Job { git push }", "Invoke-Command { git push origin main }"]) {
    assert.equal(isGitPush(fromPowerShell(cmd), { shell: "powershell" }), true, cmd);
  }
  for (const cmd of ["git ${P:-push}", "git $'push'", "git $SUB origin main"]) assert.equal(isGitPush(cmd), true, cmd);
  assert.equal(pushesEditorFilesDirectly("shopify theme push --only $'templates/index.json'"), true);
});

test("rule 4: git push named in text, or another git command, is not a push", () => {
  for (const cmd of [
    "git stash push -m wip",
    "echo git push",
    'grep -n "git push" DEVOTE-KIT.md',
    "command -v git push",
    "git log --grep push",
    'git commit -m "docs: git push runs qa first"',
    "cat >> notes.md <<'EOF'\nRun `git push` from the repo, not through `sh -c` or env.\ngit push origin main\nEOF",
    'git commit -m "use <<EOF here"',
  ]) assert.equal(isGitPush(cmd), false, cmd);
});

// 18 Dec 2026: a heredoc commit message before the push, in a kit worktree, ran the session repo's qa.
test("rule 4: a heredoc commit before the push keeps the leading cd into another repo", () => {
  const { root, other } = twoRepos();
  for (const cmd of [
    `cd "${fwd(other)}" && git commit -F - <<'EOF' && git push origin fix/x\nfix: thing\n\nbody\nEOF`,
    `cd "${fwd(other)}" && git add -A && git commit -F - <<'EOF'\nfix: thing\nEOF\ngit push origin fix/x`,
    `cd "${fwd(other)}" && git commit -q -m "$(cat <<'EOF'\nfix: thing\nEOF\n)" && git push -u origin fix/x`,
  ]) assert.equal(outside(cmd, { root, cwd: root }), true, cmd);
  assert.equal(outside(`cd "${fwd(root)}" && git commit -F - <<'EOF' && git push\nmsg\nEOF`, { root, cwd: other }), false);
});

test("rule 4 hook: the newly read spellings run qa, and text about a push does not", () => {
  const fx = gateFixture({ qaFails: true });
  try {
    for (const cmd of ["(git push)", "timeout 60 git push", "nohup git push origin main", 'git commit -m "use <<EOF here"\ngit push']) {
      const r = fx.hook(cmd);
      assert.equal(denied(r), true, cmd);
      assert.match(r.stdout, /Push blocked/, cmd);
    }
    const note = "cat >> kit-bugs.md <<'EOF'\n- a push from another repo ran this repo's qa (bash, env)\ngit push origin main\nEOF";
    assert.equal(denied(fx.hook(note)), false, note);
  } finally { fx.done(); }
});

test("rules 1 and 2 hook: quoted text and heredoc bodies are data with or without a .shopifyignore", () => {
  const bare = gateFixture({ shopifyignore: false });
  const ignored = gateFixture({ shopifyignore: true });
  try {
    for (const [tool, command] of [
      ["Bash", "git commit -m 'never shopify theme push --live'"],
      ["Bash", 'git log --oneline --grep "shopify theme push"'],
      ["Bash", "cat >> kit-bugs.md <<'EOF'\n- in bash the gate blocked `shopify theme push --live` and 'shopify theme push --unpublished'\nEOF"],
      ["PowerShell", "git commit -m 'never shopify theme push --live'"],
      ["PowerShell", "Select-String -Path DEVOTE-KIT.md -Pattern 'shopify theme publish'"],
    ]) assert.equal(denied(bare.hook(command, { tool })), false, `${tool}: ${command}`);
    for (const [tool, command] of [
      ["Bash", "shopify theme push --unpublished --json"],
      ["PowerShell", "shopify theme push --unpublished --json"],
      ["Bash", "git commit -m 'x' && shopify theme push --unpublished"],
    ]) {
      const r = bare.hook(command, { tool });
      assert.equal(denied(r), true, `${tool}: ${command}`);
      assert.match(r.stdout, /settings_data\.json/, command);
      assert.equal(denied(ignored.hook(command, { tool })), false, `with .shopifyignore, ${tool}: ${command}`);
    }
    for (const command of [
      "bash <<'EOF'\nshopify theme push --live\nEOF",
      "cat <<'EOF' | sh\nshopify theme push --live\nEOF",
      "cat >> notes.md <<'EOF'\nin bash\nEOF\nshopify theme push --live",
    ]) assert.equal(denied(ignored.hook(command)), true, command);
  } finally { bare.done(); ignored.done(); }
});

test("rule 1: a read-only curl of a preview, and an echo of ---live, are not a publish", () => {
  // 15 Dec 2026: this was denied as a publish; the `echo ---live` step matched --live.
  const seen = 'cd /tmp/scratch && UA="Mozilla/5.0"; curl -s -A "$UA" -c cj.txt -b cj.txt -L "https://dealers.example.com/account/login?preview_theme_id=186381631657" -o prev.html -w "%{http_code} %{url_effective}\\n"; curl -s -A "$UA" -L "https://dealers.example.com/account/login" -o live.html -w "%{http_code}\\n"; grep -o "Liquid error[^<\\"]*" prev.html | sort | uniq -c; echo ---live; grep -o "Liquid error[^<\\"]*" live.html | sort | uniq -c';
  for (const cmd of [seen, 'curl -L "https://shop.example.com/?preview_theme_id=1" -o p.html', "echo ---live"]) {
    assert.equal(isPublish(cmd), false, cmd);
  }
  for (const cmd of [
    "shopify theme push --live-x",
    "shopify theme push x--live",
    "shopify theme push --allow-livex",
    "shopify theme push --publishx",
    "shopify theme push -l",
    "shopify theme push --live",
    "shopify theme push --live=true",
    'npx shopify theme push "--allow-live"',
    "F=--live; shopify theme push $F",
    'curl -L "https://shop.example.com/?preview_theme_id=1"; shopify theme push -l',
  ]) assert.equal(isPublish(cmd), true, cmd);
});

test("rule 5: looking at whether the approval file exists makes no approval", () => {
  for (const cmd of [
    "ls -la .release-approval.json; cat .release-approval.json",
    "test -f .release-approval.json && cat .release-approval.json",
    "[ -f .release-approval.json ] && echo approved",
    "stat .release-approval.json",
  ]) assert.equal(makesApproval(cmd), false, cmd);
  for (const cmd of ["Test-Path .release-approval.json", "Get-Item .release-approval.json", "Get-ChildItem .release-approval.json"]) {
    assert.equal(makesApproval(fromPowerShell(cmd)), false, cmd);
  }
  for (const cmd of [
    "ls > .release-approval.json",
    "ls x | tee .release-approval.json",
    "test -f x || cp /tmp/a .release-approval.json",
    "touch .release-approval.json",
    "stat x; node scripts/approve.mjs --by A",
    "ls $(node scripts/approve.mjs --by A)",
    "test -f .release-approval.json || npm run approve -- --by A",
  ]) assert.equal(makesApproval(cmd), true, cmd);
  assert.equal(denied(runGate("Bash", { command: "ls -la .release-approval.json; cat .release-approval.json" })), false);
  assert.equal(denied(runGate("Write", { file_path: ".release-approval.json", content: "{}" })), true);
  assert.equal(denied(runGate("Bash", { command: 'npm run approve -- --by "A"' })), true);
});

test("live pull hook: the clean-tree check reads the folder the pull writes into", () => {
  const fx = gateFixture();
  const main = fx.root;
  const wt = `${main}-wt`;
  try {
    mkdirSync(join(main, "config"), { recursive: true });
    writeFileSync(join(main, "config", "settings_data.json"), "{}\n");
    git(main, "add", "config/settings_data.json");
    git(main, "commit", "-q", "-m", "theme");
    git(main, "worktree", "add", "-q", wt, "-b", "wt");
    writeFileSync(join(main, "config", "settings_data.json"), '{"dirty":true}\n');
    const pullInto = `cd "${fwd(wt)}" && shopify theme pull --store acme --live --path .`;
    assert.equal(denied(fx.hook(pullInto)), false, "clean target worktree, dirty session folder");
    assert.equal(denied(fx.hook(`shopify theme pull --store acme --live --path "${fwd(wt)}"`)), false, "--path to the clean worktree");
    assert.equal(denied(fx.hook(`shopify theme pull --store acme --live --path "${fwd(`${main}-new`)}"`)), false, "a new folder");
    const here = fx.hook("shopify theme pull --store acme --live");
    assert.equal(denied(here), true, "dirty session folder");
    assert.match(here.stdout, /settings_data\.json/);
    assert.equal(denied(fx.hook(`cd "${fwd(wt)}" && shopify theme pull --store acme --live --path "${fwd(main)}"`)), true, "--path back into the dirty folder");
    const unknownDir = fx.hook('cd "$THEME" && shopify theme pull --store acme --live');
    assert.equal(denied(unknownDir), true, "folder from a variable");
    assert.match(unknownDir.stdout, /could not tell which folder/);
    assert.equal(denied(fx.hook(`shopify theme pull --theme 1 --path "${fwd(wt)}"; env shopify theme pull --store acme --live`)), true, "a wrapped live pull beside a plain pull");
    for (const path of ["~/dirty-repo", "--path=~/dirty-repo"]) {
      const cmd = `cd "${fwd(wt)}" && shopify theme pull --store acme --live ${path.startsWith("--") ? path : `--path ${path}`}`;
      assert.equal(denied(fx.hook(cmd)), true, cmd);
    }
    assert.equal(denied(fx.hook(`export SHOPIFY_FLAG_PATH="${fwd(main)}"; cd "${fwd(wt)}" && shopify theme pull --store acme --live`)), true, "SHOPIFY_FLAG_PATH exported first");
    for (const cmd of [
      `cd "${fwd(wt)}" && ln -s "${fwd(main)}" nl; shopify theme pull --store acme --live --path nl`,
      `cd "${fwd(wt)}" && mv "${fwd(main)}-elsewhere" ./newdir && shopify theme pull --store acme --live --path newdir`,
      `cd "${fwd(wt)}" && ln -s "${fwd(main)}/config" cfg && shopify theme pull --store acme --live`,
      `shopify theme pull --store acme --live --path "${fwd(`${main}-new`)}" & ln -s "${fwd(main)}" "${fwd(`${main}-new`)}"`,
      `shopify theme pull --store acme --live --path="${fwd(main)}" --path "${fwd(wt)}"`,
    ]) assert.equal(denied(fx.hook(cmd)), true, cmd);
    for (const cmd of [
      `cd "${fwd(wt)}"; New-Item -ItemType Junction -Path j2 -Target "${fwd(main)}"; shopify theme pull --store acme --live --path j2`,
      `cd "${fwd(wt)}"; Move-Item "${fwd(main)}-elsewhere" .\\mv2; shopify theme pull --store acme --live --path mv2`,
    ]) assert.equal(denied(fx.hook(cmd, { tool: "PowerShell" })), true, cmd);
    assert.equal(denied(fx.hook(`cd "${fwd(wt)}" && git stash list && shopify theme pull --store acme --live --path . && git status`)), false, "git reads around a pull");
    writeFileSync(join(wt, "config", "settings_data.json"), '{"wt":true}\n');
    assert.equal(denied(fx.hook(pullInto)), true, "dirty target worktree");
    mkdirSync(`${main}-plain`);
    assert.equal(denied(fx.hook(`shopify theme pull --store acme --live --path "${fwd(`${main}-plain`)}"`)), false, "an empty folder outside git");
    mkdirSync(join(`${main}-plain`, "sections"));
    assert.equal(denied(fx.hook(`shopify theme pull --store acme --live --path "${fwd(`${main}-plain`)}"`)), true, "theme files outside git");
  } finally {
    rmSync(`${main}-plain`, { recursive: true, force: true });
    rmSync(wt, { recursive: true, force: true });
    fx.done();
  }
});
