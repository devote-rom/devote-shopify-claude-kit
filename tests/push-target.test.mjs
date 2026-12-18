// Rule 4 of the ship gate runs npm run qa before a git push. These tests replay the command lines
// that were denied with the wrong repo's qa (30 Nov, 7 Dec and three times on 14 Dec 2026), with the
// folder names made generic, against a project repo and other repos made here.
//
// Each earlier fix taught the gate one more command shape, and the next shape came straight back.
// pushPlan() reads where git will actually run instead, so every shape below is judged by the repo
// it pushes: this project or one sharing its .git folder or a remote is gated with qa run in that
// repo, another repo with the kit runs its own qa, any other repo runs none, and a folder the gate
// cannot work out stays gated with this project's qa.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cpSync } from "node:fs";
import { pushPlan } from "../scripts/push-target.mjs";

const GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: GIT_ENV, stdio: "pipe" });
const fwd = (p) => p.replace(/\\/g, "/");
const bashForm = (p) => (process.platform === "win32" ? fwd(p).replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`) : p);
const real = (p) => realpathSync.native(p);
const same = (a, b) => (process.platform === "win32" ? real(a).toLowerCase() === real(b).toLowerCase() : real(a) === real(b));

function repo(dir, remote) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  git(dir, "commit", "-q", "--allow-empty", "-m", "init");
  if (remote) git(dir, "remote", "add", "origin", remote);
  return dir;
}

/** A project repo, a worktree of it, a clone sharing its remote, a plain other repo and one with the kit. */
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "gate-replay-"));
  const project = repo(join(base, "brand theme"), "https://github.com/acme/theme.git");
  writeFileSync(join(project, "package.json"), JSON.stringify({ scripts: { qa: "node -e 0" } }));
  const worktree = join(base, "brand hotfix");
  git(project, "worktree", "add", "-q", "-b", "hotfix", worktree);
  const sharesRemote = repo(join(base, "theme copy"), "git@github.com:acme/theme.git");
  for (const d of [worktree, sharesRemote]) writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { qa: "node -e 0" } }));
  const other = repo(join(base, "other repo"), "git@github.com:acme/other-tool.git");
  const kitRepo = repo(join(base, "kit repo"), "git@github.com:acme/another-theme.git");
  writeFileSync(join(kitRepo, ".devote-kit-version"), "0\n");
  writeFileSync(join(kitRepo, "package.json"), JSON.stringify({ scripts: { qa: "node -e 0" } }));
  return { base, project, worktree, sharesRemote, other, kitRepo };
}

// The five command lines denied with the session project's qa, each with the target folder as D.
const SHAPES = {
  "30 Nov: cd then push": (d) => `cd "${fwd(d)}" && git push origin fix/x`,
  "7 Dec: Git Bash drive path, two refs, 2>&1 | tail": (d) => `cd "${bashForm(d)}" && git push origin master feat/x 2>&1 | tail -5`,
  "14 Dec: add, commit with a heredoc message, push": (d) =>
    `cd "${fwd(d)}" && git add -A && git commit -q -m "$(cat <<'EOF'\nmsg\n\nmore text\nEOF\n)" && git push -u origin fix/x`,
  "14 Dec: git -C with -c credential helpers": (d) =>
    `git -C "${fwd(d)}" -c credential.helper= -c "credential.helper=!gh auth git-credential" push origin fix/x`,
  "14 Dec: cd then git -c credential helpers": (d) =>
    `cd "${fwd(d)}" && git -c credential.helper= -c credential.helper='!gh auth git-credential' push -u origin fix/x`,
};
// Lines quoted in the kit's bug log for the same class, generic names only.
const LOGGED = {
  "7 Dec log: Git Bash path, no pipe": (d) => `cd "${bashForm(d)}" && git push origin master feat/image-fill`,
  "7 Dec log: pipe then status": (d) => `cd "${bashForm(d)}" && git push origin master feat/image-fill 2>&1 | tail -8 && git status -sb | head -1`,
  "14 Dec log: plain -C": (d) => `git -C "${fwd(d)}" push origin fix/x`,
};
const ALL = { ...SHAPES, ...LOGGED };

const plan = (command, root, cwd, extra = {}) => pushPlan(command, { root, cwd, env: {}, ...extra });
const qaDirs = (p) => p.qa.map((q) => q.dir);

test("replay: each denied line pushing another repo with no kit runs no qa at all", () => {
  const f = fixture();
  for (const [name, shape] of Object.entries(ALL)) {
    const p = plan(shape(f.other), f.project, f.project);
    assert.deepEqual(qaDirs(p), [], `${name}\n${shape(f.other)}\n${JSON.stringify(p, null, 1)}`);
    assert.equal(p.pushes.length, 1, name);
    assert.equal(p.pushes[0].kind, "other", name);
  }
});

test("replay: the same lines pushing another repo that has the kit run that repo's qa, not the project's", () => {
  const f = fixture();
  for (const [name, shape] of Object.entries(ALL)) {
    const p = plan(shape(f.kitRepo), f.project, f.project);
    assert.equal(p.qa.length, 1, `${name}: ${JSON.stringify(p)}`);
    assert.ok(same(p.qa[0].dir, f.kitRepo), `${name}: qa in ${p.qa[0].dir}`);
  }
});

test("replay: the same lines pushing the project, a worktree of it or a repo sharing its remote stay gated, with qa in that repo", () => {
  const f = fixture();
  for (const target of [f.project, f.worktree, f.sharesRemote]) {
    for (const [name, shape] of Object.entries(ALL)) {
      for (const cwd of [f.project, f.other]) {
        const p = plan(shape(target), f.project, cwd);
        assert.equal(p.qa.length, 1, `${name} -> ${target}: ${JSON.stringify(p)}`);
        assert.ok(same(p.qa[0].dir, target), `${name} -> ${target}: qa ran in ${p.qa[0].dir}`);
      }
    }
  }
});

test("a bare push is judged by the hook's working folder", () => {
  const f = fixture();
  assert.deepEqual(qaDirs(plan("git push", f.project, f.other)), [], "session sitting in another repo");
  assert.deepEqual(qaDirs(plan("git push origin x 2>&1 | tail -3", f.project, f.other)), []);
  const inProject = plan("git push", f.project, f.project);
  assert.equal(inProject.qa.length, 1);
  assert.ok(same(inProject.qa[0].dir, f.project));
  const inWorktree = plan("git push", f.project, f.worktree);
  assert.ok(same(inWorktree.qa[0].dir, f.worktree));
  const sub = join(f.project, "sub", "dir");
  mkdirSync(sub, { recursive: true });
  assert.ok(same(plan("git push", f.project, sub).qa[0].dir, f.project), "a subfolder of the project is the project");
});

test("a folder known only at run time stays gated, with this project's qa and the reason", () => {
  const f = fixture();
  const O = fwd(f.other);
  for (const cmd of [
    'cd "$X" && git push',
    "cd $(pwd)/.. && git push",
    "cd `pwd`/.. && git push",
    "cd - && git push",
    `pushd "${O}" && popd && git push`,
    `(cd "${O}" && git push)`,
    `{ cd "${O}" && git push; }`,
    `f() { cd "${O}"; }; f; git push`,
    `eval "cd '${O}'" && git push`,
    `cd "${O}" && source ./env.sh && git push`,
    `git -C "$REPO" push`,
    `cd "${O}" && git push $REMOTE`,
    `echo $(cd "${O}" && git push)`,
    `bash -c "cd '${O}' && git push"`,
    `if true; then cd "${O}"; fi; git push`,
    "git push",
  ]) {
    const p = plan(cmd, f.project, cmd === "git push" ? undefined : f.project, { expected: 1 });
    assert.equal(p.qa.length, 1, `${cmd}: ${JSON.stringify(p)}`);
    assert.ok(same(p.qa[0].dir, f.project), `${cmd}: qa in ${p.qa[0].dir}`);
    assert.match(p.qa[0].why, /\S/, cmd);
  }
});

test("what runs before the push cannot move it back into the project unseen", () => {
  const f = fixture();
  const O = fwd(f.other);
  const R = fwd(f.project);
  for (const cmd of [
    `cd "${O}" && cd "${R}" && git push`,
    `cd "${O}"; command cd "${R}"; git push`,
    `cd "${O}"; builtin cd "${R}"; git push`,
    `cd "${O}" && printf 'gitdir: %s' "${R}/.git" > .git && git push`,
    `cd "${O}" && git config remote.origin.url https://github.com/acme/theme.git && git push`,
    `cd "${O}" && git remote set-url origin https://github.com/acme/theme.git && git push`,
    `cd "${O}" && export GIT_DIR="${R}/.git" && git push`,
    `cd "${O}" && GIT_DIR="${R}/.git" git push`,
    `cd "${O}"; shopt -s expand_aliases; alias git='git -C "${R}"'; git push`,
    `cd "${O}" && git -c remote.origin.url=https://github.com/acme/theme.git push`,
    `cd "${O}" && git -c alias.x='!cd "${R}" && git push' x && git push`,
    `cd "${O}" && git --git-dir="${R}/.git" push`,
    `cd "${O}" && git push https://github.com/acme/theme.git HEAD:main`,
    `cd "${O}" && git push "${R}" HEAD:main`,
    `cd "${O}" && git push --repo="${R}"`,
    `cd "${O}" || true; git push`,
    `cd "${O}" && git push 2>&1 | tail -5 || git push`,
    `cd "${O}" | tail -1 && git push`,
    `true && cd "${O}"; git push`,
    `cd "${O}" & git push`,
    `echo hi # ; cd "${O}"\ngit push`,
    `cd "${O}"\necho "<<EOF"\ncd "${R}"\nEOF\ngit push`,
  ]) {
    const p = plan(cmd, f.project, f.project, { expected: (cmd.match(/git push/g) || []).length });
    // A push naming the project's remote or folder is gated in the repo it pushes from; the rest
    // could not be followed, so the project's own qa runs.
    const namesProject = /push (?:https:|"|--repo)/.test(cmd);
    assert.ok(p.qa.length >= 1 && (namesProject || p.qa.some((q) => same(q.dir, f.project))), `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("ordinary steps around the push do not stop it being judged by its own repo", () => {
  const f = fixture();
  const O = fwd(f.other);
  for (const cmd of [
    `cd "${O}" && echo ok && git push`,
    `cd "${O}" #\ngit push`,
    `cd "${O}" && git status -sb && git log --oneline -3 && git push`,
    `cd "${O}" && npm test && git push origin fix/x`,
    `cd "${O}" && git push 2>&1 | tee push.log`,
    `cd "${O}" && SKIP_QA=1 git push`,
    `cd "${O}" && git remote -v && git push`,
    `cd "${O}" && git push origin "$(git branch --show-current)"`,
    `cd "${O}" && git push && cd "${fwd(f.project)}" && git status`,
    `git -C .. -C "other repo" push`,
    `cd ../"other repo" && git push`,
  ]) {
    const p = plan(cmd, f.project, f.project);
    assert.deepEqual(qaDirs(p), [], `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("a command pushing two repos runs the qa each needs", () => {
  const f = fixture();
  const p = plan(`git -C "${fwd(f.other)}" push && git -C "${fwd(f.kitRepo)}" push && git push`, f.project, f.project);
  const dirs = qaDirs(p);
  assert.equal(dirs.length, 2, JSON.stringify(p));
  assert.ok(dirs.some((d) => same(d, f.kitRepo)) && dirs.some((d) => same(d, f.project)));
});

test("PowerShell: Set-Location and Windows paths are followed the same way", { skip: process.platform !== "win32" }, async () => {
  const { fromPowerShell } = await import("../scripts/qa/ship-gate.mjs");
  const f = fixture();
  const win = f.other.replace(/\//g, "\\");
  for (const cmd of [
    `Set-Location "${win}"; git push origin fix/x`,
    `Set-Location -Path '${win}'; git -c credential.helper= push`,
    `cd "${win}"; git push 2>&1 | Select-Object -Last 5`,
  ]) {
    const p = plan(fromPowerShell(cmd), f.project, f.project, { shell: "powershell" });
    assert.deepEqual(qaDirs(p), [], `${cmd}: ${JSON.stringify(p)}`);
  }
  const back = plan(fromPowerShell(`Set-Location "${win}"; Set-Location "${f.project}"; git push`), f.project, f.project, { shell: "powershell" });
  assert.ok(same(back.qa[0].dir, f.project));
});

test("hook: each replayed line runs qa only where it belongs", () => {
  const f = fixture();
  const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
  for (const file of ["qa/ship-gate.mjs", "dev-store.mjs", "platform.mjs", "push-target.mjs", "shell-parse.mjs"]) cpSync(join(scripts, file), join(f.project, "scripts", file));
  // Each qa leaves a marker so the test sees which repo's qa ran, and fails so a gated push is denied.
  const failingQa = { scripts: { qa: "node -e \"require('fs').writeFileSync('qa-ran','');process.exit(1)\"" } };
  writeFileSync(join(f.project, "package.json"), JSON.stringify(failingQa));
  writeFileSync(join(f.kitRepo, "package.json"), JSON.stringify(failingQa));
  const env = { ...GIT_ENV };
  delete env.SKIP_QA;
  const hook = (command) => spawnSync(process.execPath, [join(f.project, "scripts", "qa", "ship-gate.mjs")], {
    input: JSON.stringify({ tool_name: "Bash", cwd: f.project, tool_input: { command } }), env, encoding: "utf8",
  });
  const ran = (dir) => { try { return Boolean(realpathSync(join(dir, "qa-ran"))); } catch { return false; } };
  const clear = () => { for (const d of [f.project, f.kitRepo]) spawnSync(process.execPath, ["-e", `try{require('fs').unlinkSync(${JSON.stringify(join(d, "qa-ran"))})}catch{}`]); };
  for (const [name, shape] of Object.entries(SHAPES)) {
    clear();
    const r = hook(shape(f.other));
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /"deny"/, `${name}: ${r.stdout}`);
    assert.equal(ran(f.project), false, `${name}: the project's qa ran for another repo's push`);
    clear();
    const k = hook(shape(f.kitRepo));
    assert.match(k.stdout, /"deny"/, `${name}: kit repo's failing qa`);
    assert.equal(ran(f.kitRepo), true, `${name}: the kit repo's own qa ran`);
    assert.equal(ran(f.project), false, `${name}: not the project's`);
    clear();
    const own = hook(shape(f.project));
    assert.match(own.stdout, /"deny"/, `${name}: the project's own push is gated`);
    assert.equal(ran(f.project), true, name);
  }
  clear();
  const unknown = hook('cd "$X" && git push');
  assert.match(unknown.stdout, /"deny"/);
  assert.match(unknown.stdout, /could not tell/i);
  assert.equal(ran(f.project), true);
});

// Found by the adversarial review of this change (14 Dec 2026). Each was a one-command way past rule 4.
test("review: a heredoc delimiter spelled with $'...' or $\"...\" is not followed", () => {
  const f = fixture();
  for (const d of ["E$'F'", 'E$"F"', "E$x", "E`x`"]) {
    const cmd = `cat <<${d}\nE\ncd "${fwd(f.other)}"\nEF\ngit push`;
    const p = plan(cmd, f.project, f.project, { expected: 1 });
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("review: a push of the project's repo or remote from a checkout with no qa script runs the project's qa", () => {
  const f = fixture();
  const scratch = repo(join(f.base, "scratch"), "git@github.com:acme/unrelated.git");
  const bare = repo(join(f.base, "bare clone"), "https://github.com/acme/theme");
  for (const [cmd, cwd] of [
    ["git push https://github.com/acme/theme.git HEAD:main", scratch],
    [`cd "${fwd(scratch)}" && git push git@github.com:acme/theme.git HEAD:main`, f.project],
    ["git push", bare],
  ]) {
    const p = plan(cmd, f.project, cwd);
    assert.equal(p.qa.length, 1, `${cmd}: ${JSON.stringify(p)}`);
    assert.ok(same(p.qa[0].dir, f.project), `${cmd}: qa in ${p.qa[0].dir}`);
  }
});

test("review: in bash only cd and pushd move the folder; Set-Location, CD, chdir and sl do not", () => {
  const f = fixture();
  for (const cd of ["CD", "Set-Location", "set-location", "sl", "chdir", "Push-Location"]) {
    const cmd = `${cd} "${fwd(f.other)}"; git push`;
    const p = plan(cmd, f.project, f.project);
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("review: nesting deep enough to overflow the stack is not followed, and never throws", () => {
  const f = fixture();
  for (const deep of ["$(".repeat(1500) + "x" + ")".repeat(1500), "(".repeat(3000) + "x" + ")".repeat(3000), "<(".repeat(3000) + "x" + ")".repeat(3000)]) {
    const cmd = `git -C "${fwd(f.other)}" push origin b; echo ${deep}`;
    const p = plan(cmd, f.project, f.project, { expected: 1 });
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), JSON.stringify(p.qa));
  }
});

test("review: a program run before a later cd or git -C may have swapped the folder, so those are not followed", () => {
  const f = fixture();
  mkdirSync(join(f.other, "sub"));
  const O = fwd(f.other);
  for (const cmd of [
    `cd "${O}" && node -e "swap()" && cd ./sub && git push`,
    `cd "${O}" && node -e "swap()" && git -C ./sub push`,
    `cd "${O}" && cd "$(node pick.js)" && git push`,
  ]) {
    const p = plan(cmd, f.project, f.project);
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
  assert.deepEqual(qaDirs(plan(`cd "${O}" && npm test && git push`, f.project, f.project)), [], "the push's own folder was entered before the program ran");
});

test("review: file:// URLs and backslash paths to the project's folder count as the project", () => {
  const f = fixture();
  const url = `file:///${fwd(f.project).replace(/^\//, "")}`;
  const backslashed = `git push "${f.project.replace(/\//g, "\\")}" HEAD:x`;
  const cmds = [`git push "${url}" HEAD:x`];
  if (process.platform === "win32") cmds.push(backslashed);
  for (const cmd of cmds) {
    const p = plan(cmd, f.project, f.other);
    assert.equal(p.qa.length, 1, `${cmd}: ${JSON.stringify(p)}`);
  }
  if (process.platform !== "win32") {
    const p = plan(backslashed, f.project, f.other);
    assert.deepEqual(qaDirs(p), [], `off Windows a backslash is part of a folder name, so git pushes to a folder that is not the project: ${JSON.stringify(p)}`);
  }
});

test("review: PowerShell script blocks are not followed", () => {
  const f = fixture();
  for (const cmd of [`try { cd '${fwd(f.project)}'; git push } catch { }`, `1 | ForEach-Object { cd '${fwd(f.project)}' }; git push`]) {
    const p = plan(cmd, f.project, f.other, { shell: "powershell", expected: 1 });
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("review: set -e, a plain export and a git config read no longer gate another repo's push", () => {
  const f = fixture();
  const O = fwd(f.other);
  for (const cmd of [
    `set -euo pipefail; cd "${O}" && git push`,
    `export NODE_ENV=test && cd "${O}" && git push`,
    `cd "${O}" && git config user.email && git push`,
  ]) assert.deepEqual(qaDirs(plan(cmd, f.project, f.project)), [], cmd);
  for (const cmd of [
    `cd "${O}" && export PATH="${fwd(f.project)}:$PATH" && git push`,
    `cd "${O}" && PATH=/x git push`,
    `set -a; cd "${O}" && git push`,
  ]) assert.ok(plan(cmd, f.project, f.project).qa.length === 1, cmd);
});

test("review: a link with .. after it is not followed when the shell and git would read it differently", async () => {
  const { symlinkSync } = await import("node:fs");
  const f = fixture();
  mkdirSync(join(f.project, "inner"));
  symlinkSync(join(f.project, "inner"), join(f.other, "link2"), process.platform === "win32" ? "junction" : "dir");
  const O = fwd(f.other);
  for (const [cmd, cwd] of [
    [`cd -P "${O}/link2/.." && git push`, f.base],
    [`set -P; cd "${O}/link2/.." && git push`, f.base],
    ["cd -P ./link2/.. && git push", f.other],
    ["cd ./link2 && cd .. && git push", f.other],
    [`git -C "${O}/link2/.." push`, f.base],
  ]) {
    const p = plan(cmd, f.project, cwd);
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
});

test("review: a .git file written before the push is seen however the name is quoted", () => {
  const f = fixture();
  mkdirSync(join(f.other, "sub3"));
  const S = fwd(join(f.other, "sub3"));
  const R = fwd(f.project);
  for (const cmd of [
    `cd "${S}" && echo gitdir: ${R}/.g'i't > .g'i't && git push`,
    `cd "${S}" && echo gitdir: x > .g"i"t && git push`,
    `cd "${S}" && echo gitdir: x > .g\\it && git push`,
    `cd "${S}" && cp ../f {.git,} && git push`,
    `cd "${S}" && echo x > "$F" && git push`,
  ]) {
    const p = plan(cmd, f.project, f.base, { expected: 1 });
    assert.ok(p.qa.some((q) => same(q.dir, f.project)), `${cmd}: ${JSON.stringify(p)}`);
  }
  assert.deepEqual(qaDirs(plan(`cd "${S}" && git status > /dev/null && git push`, f.project, f.base)), []);
});
