// Which repository each git push in a command runs in, read the way the shell will run it.
//
// The ship gate (scripts/qa/ship-gate.mjs, rule 4) runs npm run qa before a push. Until 1.15 it ran
// the session project's qa for every push it could not prove went elsewhere, and it could prove that
// only for a short list of command shapes: plain cd and git steps (30 Nov 2026), then those plus
// 2>&1 | tail (7 Dec). On 14 Dec three more shapes came back the same day (a commit with a heredoc
// message, git -C with -c credential helpers, cd then git -c), each denied with a theme's guard
// failures on a push of a different repo. A list of shapes always misses the next one.
//
// So this module parses the command (quotes, $(...), heredocs, comments, pipes, && || ; and
// newlines), starts from the folder the hook says the command runs in, follows cd, pushd and
// Set-Location to literal folders and git -C, and asks git which repository that folder is. Whatever
// it cannot follow (a folder from a variable, cd -, a cd inside a subshell, a function or an if, eval,
// a step that changes the shell or names a .git folder) it reports with the reason, and the caller
// stays gated. It never guesses a folder.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitBashPath } from "./platform.mjs";
import { parseShell } from "./shell-parse.mjs";

// ---------------------------------------------------------------------------------------------
// Following the folder.

const lowerOnWindows = (s) => (process.platform === "win32" ? s.toLowerCase() : s);
const samePath = (a, b) => lowerOnWindows(a) === lowerOnWindows(b);
const unknown = (reason) => ({ reason });

/** An existing directory's real path, or null. A relative path needs a known starting folder. */
export function realDir(path, from) {
  if (path === null || path === undefined || path === "") return null;
  const native = gitBashPath(path);
  if (!isAbsolute(native) && !from) return null;
  try {
    const real = realpathSync.native(from ? resolve(from, native) : native);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

const isAssignment = (w) => /^[A-Za-z_]\w*\+?=/.test(w.raw);
/** A program's name as the system finds it: no folder, no .exe, and on Windows no case. */
const programName = (w) => (w.text === null ? null : lowerOnWindows(basename(gitBashPath(w.text)).replace(/\.(?:exe|cmd|bat|ps1)$/i, "")));

// Every spelling of a folder change on any shell. Only the ones the shell in use really has are
// followed (FOLLOWED_CD): in Git Bash, Set-Location or CD is "command not found", and after a ;
// the push runs where it was.
const DIR_CHANGERS = new Set(["cd", "pushd", "chdir", "set-location", "sl", "push-location"]);
const FOLLOWED_CD = { bash: new Set(["cd", "pushd"]), powershell: DIR_CHANGERS };
// Programs that only read or print. A step running anything else before a later cd or git -C may
// have changed the folders that cd or -C names (a junction swapped in), so those stop being followed.
const INERT = new Set(["echo", "printf", "cat", "true", "false", ":", "ls", "pwd", "head", "tail", "grep", "wc", "sleep",
  "test", "[", "git", "write-output", "write-host", "get-content", "gc", "select-object", "select-string", "sls",
  "get-childitem", "gci", "dir"]);
// Variables that change which program runs as git, where the shell looks for folders, or what it runs.
const SHELL_VARIABLES = /^(?:PATH|HOME|CDPATH|ENV|BASH_ENV|PWD|OLDPWD|IFS|SHELLOPTS|BASHOPTS|XDG_CONFIG_HOME|PROMPT_COMMAND|GIT_\w*)$/i;
const variableName = (text) => (text ?? "").match(/^([A-Za-z_]\w*)\+?=/)?.[1] ?? null;
// Builtins and programs that change the shell itself (its folder, variables, aliases) or run text as
// commands. After one of these, where a later push runs, or which repo it reaches, is not known.
const SHELL_CHANGERS = new Set(["popd", "pop-location", "export", "declare", "typeset", "local", "readonly", "set",
  "shopt", "unset", "alias", "unalias", "source", ".", "eval", "exec", "builtin", "command", "enable", "hash", "trap",
  "env", "sudo", "xargs", "sh", "bash", "zsh", "dash", "ksh", "fish", "pwsh", "powershell", "cmd", "iex",
  "invoke-expression", "invoke-command", "icm", "start-job", "set-item", "si", "new-alias", "set-alias", "nal", "sal",
  "set-variable", "sv", "new-variable", "nv"]);
// Wrappers that run the git after them: a push behind one is still a push, but not followed.
const WRAPPERS = new Set(["env", "sudo", "command"]);

// git's own options before its subcommand that keep git in the folder it was started in.
const GIT_PLAIN_OPTIONS = new Set(["-p", "-P", "--paginate", "--no-pager", "--no-replace-objects", "--no-lazy-fetch",
  "--no-optional-locks", "--no-advice", "--literal-pathspecs", "--glob-pathspecs", "--noglob-pathspecs",
  "--icase-pathspecs"]);
// -c keys that send a push to another remote (or another repo) than the folder's own config says.
const REDIRECTING_CONFIG = /^(?:remote|url|branch|include|includeif|alias)\.|^core\.(?:worktree|bare)$/i;

/** git's words split into its options and subcommand: { dirs, configs, sub, args } or { error }. */
function gitParts(words) {
  const dirs = [];
  const configs = [];
  let i = 1;
  for (; i < words.length; i++) {
    const w = words[i].text;
    if (w === null) return { error: "a git option known only at run time" };
    if (!w.startsWith("-")) break;
    if (w === "-C" || w === "-c") {
      const v = words[++i]?.text;
      if (v === null || v === undefined || (w === "-C" && v === "")) return { error: `git ${w} with a value known only at run time` };
      (w === "-C" ? dirs : configs).push(v);
      continue;
    }
    if (GIT_PLAIN_OPTIONS.has(w)) continue;
    return { error: `git ${w.split("=")[0]}, which can point git at another repo` };
  }
  const sub = words[i]?.text;
  if (sub === null) return { error: "a git subcommand known only at run time" };
  return { dirs, configs, sub, args: words.slice(i + 1) };
}

// git subcommands that change which repo a folder is, or where its pushes go. Their read-only forms
// (git remote -v, git config --get) are fine.
const REPO_CHANGERS = new Set(["init", "clone", "remote", "config", "worktree", "submodule"]);
function readsOnly(sub, args) {
  const a = args.map((w) => w.text);
  if (a.includes(null)) return false;
  if (sub === "remote") return a.every((x) => x === "-v" || x === "--verbose") || a[0] === "get-url" || a[0] === "show";
  if (sub === "config") {
    if (a.some((x) => /^(?:set|unset|rename-section|remove-section|edit|--add|--unset|--unset-all|--replace-all|--rename-section|--remove-section|-e|--edit|--file|-f|--blob)$/.test(x))) return false;
    const bare = a.filter((x) => !x.startsWith("-"));
    return a.some((x) => /^(?:get|list|--get|--get-all|--get-regexp|--get-urlmatch|--list|-l)$/.test(x)) || bare.length === 1;
  }
  if (sub === "worktree") return a[0] === "list";
  if (sub === "submodule") return a.length === 0 || a[0] === "status";
  return false;
}

/** Whether set or export only changes error handling or plain variables, not the shell's folder or programs. */
function harmlessShellSetting(name, args) {
  const a = args.map((w) => w.text);
  if (a.includes(null)) return false;
  if (name === "set") return a.every((x) => /^[-+][euxvoEhBCHT]+$|^(?:pipefail|errexit|nounset|xtrace|noclobber)$/.test(x));
  if (name === "export") return a.every((x) => !x.startsWith("-") && !SHELL_VARIABLES.test(variableName(x) ?? x));
  return false;
}

// A .git folder or file, or a variable that moves git to another repo, named in a word as the shell
// passes it (quotes removed, so .g'i't counts), or in a brace expansion.
const NAMES_A_REPO = /(?:^|[\\/=:{},\s])\.git(?:$|[\\/{},\s])|\bGIT_(?:DIR|WORK_TREE|COMMON_DIR|CONFIG\w*|NAMESPACE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CEILING_DIRECTORIES)\b/;
const WRITES = new Set([">", ">>", ">|", "<>", "&>", "&>>"]);
const NOWHERE = /^(?:\/dev\/null|nul|\$null)$/i;
/** Files a step writes through a redirect: [{ target }] with target null when it is known only at run time. */
const writtenFiles = (cmd) => cmd.redirs.filter((r) => WRITES.has(r.op) && r.target).map((r) => r.target.text).filter((t) => t === null || !NOWHERE.test(t));

/** Why a step that is not a push or a plain cd can move a later push, or null when it cannot. */
function stepHazard(cmd) {
  if (cmd.kind !== "simple") return "a subshell or { } group";
  const named = [...cmd.words, ...cmd.redirs.map((r) => r.target).filter(Boolean)].find((w) => NAMES_A_REPO.test(w.lit));
  if (named) return `${named.lit.trim()} named before the push, which can point it at another repo`;
  if (writtenFiles(cmd).includes(null)) return "a redirect into a file named at run time";
  const words = cmd.words.filter((w) => !isAssignment(w));
  const shellVar = cmd.words.filter(isAssignment).map((w) => variableName(w.raw)).find((n) => SHELL_VARIABLES.test(n));
  if (shellVar) return `${shellVar} set before the push`;
  if (!words.length) return null;
  const name = programName(words[0]);
  if (name === null) return "a command named by a variable";
  if (harmlessShellSetting(name, words.slice(1))) return null;
  if (DIR_CHANGERS.has(name)) return `${name} where the gate cannot follow it`;
  if (SHELL_CHANGERS.has(name)) return `${name}, which can change the shell the push runs in`;
  if (name !== "git") return null;
  const g = gitParts(words);
  if (g.error) return g.error;
  if (g.configs.some((c) => /^alias\./i.test(c))) return "git -c alias..., which can run any command";
  if (REPO_CHANGERS.has(g.sub) && !readsOnly(g.sub, g.args)) return `git ${g.sub}, which can change which repo or remote a push uses`;
  return null;
}

/** Whether a simple command is a git push: null, or { words } of git onward, or { wrapped }. */
function pushOf(cmd) {
  if (cmd.kind !== "simple") return null;
  const words = cmd.words.filter((w) => !isAssignment(w));
  if (!words.length) return null;
  const name = programName(words[0]);
  if (WRAPPERS.has(name)) return words.some((w) => w.text === "push") ? { wrapped: name } : null;
  if (name !== "git") return null;
  const g = gitParts(words);
  if (g.error) return words.some((w) => w.text === "push") ? { error: g.error } : null;
  if (g.sub !== "push") return null;
  const shellVar = cmd.words.filter(isAssignment).map((w) => variableName(w.raw)).find((n) => SHELL_VARIABLES.test(n));
  return shellVar ? { error: `${shellVar} set on the push` } : { git: g };
}

// Words that run the command after them, with options and arguments of their own in between (time -p,
// timeout 60, xargs -I{}, sudo -E, Start-Process -FilePath). Behind one, the first git word is the git
// that runs: a git word that is only an argument (sudo -u git push) is read as a push, which fails
// toward checking.
const RUNNERS = new Set(["time", "timeout", "nohup", "exec", "xargs", "env", "sudo", "doas", "command", "builtin", "nice",
  "ionice", "stdbuf", "setsid", "chrt", "taskset", "unbuffer", "caffeinate", "watch", "flock", "start-process", "saps",
  "start", "if", "then", "else", "elif", "while", "until", "do", "!"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish", "pwsh", "powershell", "cmd", "eval", "iex",
  "invoke-expression", "invoke-command", "icm", "start-job"]);
const GIT_PUSH_TEXT = /(?:^|[\s;&|(`'"/\\])git(?:\.exe)?["']?\s(?:[^;&|\n]*\s)?push\b/i;
const PUSH_WORD = /(?:^|[\s,])push(?:$|[\s,])/i;

/** Whether git's subcommand (the first word after its options) is known only at run time: git ${P:-push}, git $'push'. */
function subcommandUnknown(words) {
  for (let i = 1; i < words.length; i++) {
    const t = words[i].text;
    if (t === null) return true;
    if (t === "-C" || t === "-c") { i++; continue; }
    if (!t.startsWith("-")) return false;
  }
  return false;
}

/** Whether git's words (git onward) run a push: the push subcommand, an alias for it, or a push behind options git cannot follow. */
function gitRunsPush(words) {
  const g = gitParts(words);
  if (g.error) return subcommandUnknown(words) || words.some((w) => w.text !== null && PUSH_WORD.test(w.text));
  const sub = (g.sub ?? "").toLowerCase();
  if (sub === "push") return true;
  return g.configs.some((c) => {
    const m = c.match(/^alias\.([^=]+)=(.*)$/is);
    return m && m[1].toLowerCase() === sub && (/\bpush\b/i.test(m[2]) || m[2].trimStart().startsWith("!"));
  });
}

/** Whether one simple command runs git push, behind any keyword, wrapper, shell -c or path. */
function runsGitPush(cmd) {
  const words = cmd.words.filter((w) => !isAssignment(w));
  let behindRunner = false;
  for (let i = 0; i < words.length; i++) {
    const name = programName(words[i])?.toLowerCase() ?? null;
    if (name === "git") return gitRunsPush(words.slice(i));
    if (name === null || SHELLS.has(name)) {
      const rest = words.slice(i + 1);
      if (GIT_PUSH_TEXT.test(rest.map((w) => w.lit).join(" "))) return true;
      if (name === null && rest.some((w) => w.text !== null && PUSH_WORD.test(w.text))) return true;
      if (!behindRunner) return false;
      continue;
    }
    if (name === "command" && /^-[vV]$/.test(words[i + 1]?.text ?? "")) return false;
    if (RUNNERS.has(name)) { behindRunner = true; continue; }
    if (!behindRunner) return false;
  }
  return false;
}

/**
 * How many git pushes the command runs, at any depth ($(...), subshells, groups, if and loop bodies)
 * and behind any wrapper; null when the command cannot be read. Heredoc bodies and quoted words are
 * data here, as the shell reads them; a body or string a shell runs is the caller's to read.
 */
export function pushesIn(command, { shell = "bash" } = {}) {
  const parsed = parseShell(command, { powershell: shell === "powershell" });
  if (parsed.error) return null;
  let n = 0;
  for (const cmd of allCommands(parsed.lists)) if (cmd.kind === "simple" && runsGitPush(cmd)) n++;
  return n;
}

/**
 * The first step anywhere in the command, before or after, that may create, move or link a folder:
 * anything but the inert readers, folder changes, harmless shell settings and the steps skip picks.
 * A program named at run time counts. null when there is none, a reason when the command cannot be read.
 */
export function changesFolders(command, { shell = "bash", skip = () => false } = {}) {
  const parsed = parseShell(command, { powershell: shell === "powershell" });
  if (parsed.error) return "a command that could not be read";
  for (const cmd of allCommands(parsed.lists)) {
    if (cmd.kind !== "simple" || skip(cmd)) continue;
    const words = cmd.words.filter((w) => !isAssignment(w));
    if (words.length && programName(words[0]) === null) return "a command named at run time";
    const step = opaqueStep(cmd);
    if (step) return step;
  }
  return null;
}

/** Why a step may have changed the folders a later cd or git -C names, or null for one that only reads. */
function opaqueStep(cmd) {
  if (cmd.kind !== "simple") return null;
  const words = cmd.words.filter((w) => !isAssignment(w));
  if (!words.length) return writtenFiles(cmd).length ? `a redirect into ${writtenFiles(cmd)[0]}` : null;
  const name = programName(words[0]);
  if (writtenFiles(cmd).length) return `a redirect into ${writtenFiles(cmd)[0]}`;
  return name === null || INERT.has(name) || DIR_CHANGERS.has(name) || harmlessShellSetting(name, words.slice(1)) ? null : name;
}

/** Every simple command in a parsed list, at any depth: $(...), subshells, groups, redirect targets. */
function* allCommands(lists) {
  for (const list of lists) {
    for (const pipe of list.pipes) {
      for (const cmd of pipe.cmds) yield* commandsIn(cmd);
    }
  }
}
function* commandsIn(cmd) {
  if (cmd.kind !== "simple") {
    yield cmd;
    yield* allCommands(cmd.body);
  } else {
    yield cmd;
  }
  for (const w of [...(cmd.words ?? []), ...cmd.redirs.map((r) => r.target).filter(Boolean)]) {
    for (const n of w.nested) yield* allCommands(n);
  }
}

/** Whether a command is a folder change this shell really has, so it can be followed. */
function followedCd(cmd, shell) {
  if (cmd.kind !== "simple" || !cmd.words.length || isAssignment(cmd.words[0])) return false;
  const text = cmd.words[0].text;
  return text !== null && FOLLOWED_CD[shell === "powershell" ? "powershell" : "bash"].has(shell === "powershell" ? text.toLowerCase() : text);
}

/**
 * Where a path leads when each .. is taken from the real folder reached so far, as chdir() and cd -P
 * do: through a link, .. is the parent of the link's target, not of the link.
 */
export function physicalDir(path, from) {
  const native = gitBashPath(path);
  let cur;
  let rest;
  if (isAbsolute(native)) {
    const { root } = parse(native);
    cur = root;
    rest = native.slice(root.length);
  } else {
    if (!from) return null;
    cur = from;
    rest = native;
  }
  try {
    for (const part of rest.split(/[\\/]+/)) {
      if (!part || part === ".") continue;
      cur = part === ".." ? dirname(realpathSync.native(cur)) : join(cur, part);
    }
  } catch {
    return null;
  }
  return realDir(cur, null);
}

/** The folder a cd, pushd or Set-Location moves to: { dir, logical } or { reason }. */
function cdTarget(words, here, shell) {
  const name = programName(words[0]);
  const args = words.slice(1);
  if (args.some((w) => w.text === null)) return unknown(`${name} to a folder known only at run time`);
  let a = args.map((w) => w.text);
  if (shell === "powershell") {
    const flag = a.findIndex((x) => /^-(?:path|literalpath)$/i.test(x));
    if (flag >= 0) a = [...a.slice(0, flag), ...a.slice(flag + 1)];
  } else {
    while (a[0] === "-L") a = a.slice(1);
    if (a[0] === "-P") return unknown("cd -P, which takes .. from where a link points");
    if (a[0] === "--") a = a.slice(1);
  }
  if (a.length !== 1) return unknown(`${name} with ${a.length ? "more than one folder" : "no folder"}`);
  const target = a[0];
  if (target.startsWith("-") || target.startsWith("+")) return unknown(`${name} ${target}`);
  // bash looks a bare relative name up in CDPATH first, which the gate cannot see. PowerShell has none.
  if (shell !== "powershell" && !isAbsolute(gitBashPath(target)) && !/^\.\.?(?:[\\/]|$)/.test(target)) {
    return unknown(`cd ${target}, which bash may find through CDPATH instead`);
  }
  const native = gitBashPath(target);
  if (!here.dir && !isAbsolute(native)) return unknown(`${name} ${target} with no known folder to start from`);
  // cd takes .. from the path typed (the shell's own folder name); git and chdir take it from the real
  // folder. When a link makes those two differ, which one the shell used is not certain enough.
  const logical = isAbsolute(native) ? resolve(native) : resolve(here.logical ?? here.dir, native);
  const dir = realDir(logical, null);
  if (!dir) return unknown(`${target} does not exist`);
  const physical = physicalDir(target, here.dir ?? null);
  if (!physical || !samePath(physical, dir)) return unknown(`${target} goes through a link and .., which the shell and git read differently`);
  return { dir, logical };
}

/** A push as locateSteps reads it: null, { why } when it runs but cannot be followed, or { info: git parts }. */
function pushStep(cmd) {
  const push = pushOf(cmd);
  if (!push) return null;
  return push.wrapped ? { why: `git run through ${push.wrapped}` } : push.error ? { why: push.error } : { info: push.git };
}

/**
 * Every push in the command, each with the folder it runs in ({ dir }) or why that is not known
 * ({ reason }), plus its git parts. Plain cds at the top level are followed; anything else that can
 * move the shell or the repo marks the pushes it can reach as not known.
 */
export function locatePushes(command, { cwd, shell = "bash", expected = 0 } = {}) {
  return locateSteps(command, { cwd, shell, expected, match: pushStep })
    .map(({ info, ...p }) => (p.hazard ? p : { ...p, git: info }));
}

/**
 * Every step match(cmd) picks out, with the folder it runs in ({ dir, info }) or why that is not
 * known ({ reason }). match returns null for any other step, { why } for one that runs but cannot be
 * followed, or { info }. Fewer found than expected pads the list with not-known entries.
 */
export function locateSteps(command, { cwd, shell = "bash", expected = 0, match } = {}) {
  const parsed = parseShell(command, { powershell: shell === "powershell" });
  const start = cwd ? realDir(cwd, null) : null;
  const pushes = [];
  const hazards = [];
  const fail = (reason) => {
    const found = Math.max(expected, 1);
    return Array.from({ length: found }, () => ({ reason }));
  };
  if (parsed.error) return fail(`the command could not be read (${parsed.error})`);
  if (parsed.complex) return fail(`the command uses ${parsed.complex}`);

  let state = start ? { dir: start, logical: resolve(gitBashPath(cwd)) } : unknown(cwd ? `${cwd} does not exist` : "the hook gave no working folder");
  let seq = 0;
  let opaque = null;
  for (const list of parsed.lists) {
    const background = list.sep === "&";
    const listStart = state;
    let cur = state;
    let cdBefore = false;
    let orSeen = false;
    let lost = null;
    list.pipes.forEach((pipe, k) => {
      seq++;
      if (pipe.op === "||") orSeen = true;
      const here = orSeen && cdBefore ? unknown("a step after || that may run whether or not the cd before it did") : cur;
      const single = pipe.cmds.length === 1 && !background;
      // Everything in a pipeline runs at once, and $(...) runs before its command: read all of it first.
      for (const cmd of pipe.cmds) {
        for (const inner of commandsIn(cmd)) {
          if (inner !== cmd && match(inner)) pushes.push({ seq, background, state: unknown("a step inside $(...), a subshell or a group") });
          if (inner === cmd && (match(cmd) || (single && followedCd(cmd, shell)))) continue;
          const h = stepHazard(inner);
          if (h) hazards.push({ seq, reason: h });
          opaque ??= opaqueStep(inner);
        }
      }
      for (const cmd of pipe.cmds) {
        const found = match(cmd);
        if (found) {
          pushes.push({ seq, background, state: found.why ? unknown(found.why) : here, info: found.info, opaque });
          continue;
        }
        if (single && followedCd(cmd, shell)) {
          cdBefore = true;
          cur = opaque ? unknown(`a cd after ${opaque}, which may have changed the folders it names`) : cdTarget(cmd.words, here, shell);
          if (k > 0) lost = "a cd after && that may not have run";
        }
      }
    });
    if (background) state = cdBefore ? unknown("a cd in a command sent to the background") : listStart;
    else if (lost) state = unknown(lost);
    else if (orSeen && cdBefore) state = unknown("a cd joined by ||");
    else state = cur;
  }

  const located = pushes.map((p) => {
    const hazard = hazards.find((h) => h.seq <= p.seq || p.background);
    return hazard ? { reason: hazard.reason, hazard: true } : { ...p.state, info: p.info, opaque: p.opaque };
  });
  while (located.length < expected) located.push({ reason: "a step the gate could not find in the command" });
  return located;
}

// ---------------------------------------------------------------------------------------------
// Which repo, and is it the project.

const cleanEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

/** git's output in dir, "" when it exits 1 with nothing (a config key that is not set), null on any other failure. */
function runGit(dir, args) {
  try {
    return execFileSync("git", args, { cwd: dir, env: cleanEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
  } catch (e) {
    return e.status === 1 && !String(e.stdout ?? "").trim() && !String(e.stderr ?? "").trim() ? "" : null;
  }
}

/** The repo git uses in dir: { top, common } as real paths, or null. */
export function repoAt(dir) {
  const out = runGit(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"]);
  const [top, common] = (out ?? "").split(/\r?\n/).filter(Boolean);
  if (!top || !common) return null;
  try {
    return { top: realpathSync.native(resolve(top)), common: realpathSync.native(resolve(dir, common)) };
  } catch {
    return null;
  }
}

/**
 * A remote as one comparable key: host/path for a URL or an scp address (case, a trailing / and
 * .git ignored), or path: plus the repo's common .git folder for a local path, so a clone made from
 * the project's folder matches the project.
 */
export function remoteKey(value, base) {
  const v = value.trim().replace(/^"(.*)"$/, "$1");
  const tidy = (host, path) => `${host}/${path.replace(/^\/+/, "")}`.toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "").replace(/\/+$/, "");
  const url = v.match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]*)(?::\d*)?(\/.*)?$/i);
  if (url && url[1].toLowerCase() !== "file") return tidy(url[2], url[3] ?? "");
  const scp = !/^[A-Za-z]:[\\/]/.test(v) && v.match(/^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.*)$/);
  if (scp) return tidy(scp[1], scp[2]);
  let path = v;
  if (/^file:/i.test(v)) {
    try { path = fileURLToPath(v); } catch { path = v.replace(/^file:\/\//i, ""); }
  }
  const local = resolve(base, gitBashPath(path));
  const real = realDir(local, null);
  return `path:${lowerOnWindows((real && repoAt(real)?.common) || real || local)}`;
}

/**
 * A repo's remote names and the keys of every place it can push: each remote's urls as git reads
 * them (insteadOf and pushInsteadOf applied, includes and every config file read), and any
 * branch.*.pushRemote, branch.*.remote or remote.pushDefault that names a URL rather than a remote.
 */
function remotesOf(top) {
  const listed = runGit(top, ["remote", "-v"]);
  const extra = runGit(top, ["config", "--get-regexp", "^(remote\\.pushdefault|branch\\..*\\.(remote|pushremote))$"]);
  if (listed === null || extra === null) return null;
  const names = new Set();
  const urls = [];
  for (const line of listed.split(/\r?\n/)) {
    const m = line.match(/^(\S+)\t(.*) \((?:fetch|push)\)$/);
    if (m) { names.add(m[1]); urls.push(m[2]); }
  }
  for (const line of extra.split(/\r?\n/)) {
    const value = line.replace(/^\S+\s*/, "").trim();
    if (value && value !== "." && !names.has(value)) urls.push(value);
  }
  return { names, keys: new Set(urls.map((u) => remoteKey(u, top))) };
}

/** Where git push sends to besides the repo's own remotes: a URL or path given as its repository. */
function pushTargets(args) {
  const targets = [];
  let positional = 0;
  for (let i = 0; i < args.length; i++) {
    const w = args[i].text;
    if (w === null) {
      if (positional === 0) return null;
      continue;
    }
    if (w === "--") { positional = 1; continue; }
    if (w.startsWith("--repo=")) { targets.push(w.slice(7)); continue; }
    if (w === "--repo" || w === "-o" || w === "--push-option" || w === "--receive-pack" || w === "--exec") {
      const v = args[++i]?.text;
      if (v === null || v === undefined) return null;
      if (w === "--repo") targets.push(v);
      continue;
    }
    if (w.startsWith("-")) continue;
    if (positional++ === 0) targets.push(w);
  }
  return targets;
}

const hasQa = (dir) => {
  try { return Boolean(JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.scripts?.qa); } catch { return false; }
};

/** The same subfolder of another checkout as root is of the project's checkout, or that checkout's top. */
function matchingFolder(top, projectTop, root) {
  const candidate = join(top, relative(projectTop, root));
  return existsSync(candidate) ? candidate : top;
}

/**
 * How rule 4 judges each push in a command.
 *
 * Returns { pushes, qa }: pushes as { kind, dir, repo, reason } where kind is
 *   project  the project's own repo (its .git folder, a worktree of it included): its qa runs
 *   shared   another repo sharing a remote with the project: its qa runs there, the project's way
 *   kit      another repo with the kit installed: its own npm run qa runs
 *   other    any other repo: nothing runs, it is that repo's business
 *   unknown  the folder or the repo could not be worked out: the project's qa runs, with the reason
 * and qa as the folders whose npm run qa must pass, each { dir, why }.
 */
export function pushPlan(command, { root, cwd, env = process.env, shell = "bash", expected = 0 } = {}) {
  const rootDir = realDir(root, null);
  const project = rootDir && repoAt(rootDir);
  const projectRemotes = project && remotesOf(project.top);
  const projectKeys = projectRemotes && new Set([...projectRemotes.keys, `path:${lowerOnWindows(project.common)}`]);
  const envMoves = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_CONFIG", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS", "GIT_NAMESPACE"].find((k) => env[k]);
  // Named anywhere in the command, a .git folder or one of these variables can make the push reach
  // another repo than the folder it runs in, whatever step names it.
  const named = String(command).match(/\bGIT_(?:DIR|WORK_TREE|COMMON_DIR|CONFIG\w*|NAMESPACE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CEILING_DIRECTORIES)\b|(?:^|[\s"'=:\\/])\.git(?=$|[\s"'\\/;&|)<>`])/);

  const pushes = locatePushes(command, { cwd, shell, expected }).map((p) => judge(p));
  const qa = [];
  for (const p of pushes) {
    if (p.kind === "other") continue;
    const dir = p.kind === "unknown" ? root : p.qaDir;
    const why = p.kind === "unknown" ? `could not tell which repo the push runs in: ${p.reason}` : p.why;
    if (!qa.some((q) => samePath(q.dir, dir))) qa.push({ dir, why });
  }
  return { pushes, qa };

  // A push of the project's repo or remote is never let through unchecked: a checkout with no qa
  // script of its own (an old branch, a scratch clone) is checked with this project's.
  function checked(p) {
    if (hasQa(p.qaDir)) return p;
    return { ...p, qaDir: root, why: `${p.why}; ${p.qaDir} has no qa script, so this project's qa runs` };
  }

  function judge(p) {
    if (!project || !projectKeys) return { kind: "unknown", reason: "the project's own repo or remotes could not be read" };
    if (envMoves) return { kind: "unknown", reason: `${envMoves} is set in the environment` };
    if (named) return { kind: "unknown", reason: `the command names ${named[0].trim()}, which can point a push at another repo` };
    // Only an absolute git -C can stand in for a folder the gate could not follow, never for a hazard.
    const fromC = !p.hazard && p.git?.dirs?.length && isAbsolute(gitBashPath(p.git.dirs[0]));
    if (!("dir" in p) && !fromC) return { kind: "unknown", reason: p.reason };
    let dir = p.dir ?? null;
    if (p.opaque && p.git?.dirs?.length) return { kind: "unknown", reason: `git -C after ${p.opaque}, which may have changed the folders it names` };
    for (const d of p.git?.dirs ?? []) {
      // chdir takes .. after a link from the link's target on POSIX, and from the path on Windows.
      const lexical = realDir(d, dir);
      const physical = physicalDir(d, dir);
      if (!lexical) return { kind: "unknown", reason: `git -C ${d}: no such folder` };
      if (!physical || !samePath(lexical, physical)) return { kind: "unknown", reason: `git -C ${d} goes through a link and .., which systems read differently` };
      dir = lexical;
    }
    const risky = (p.git?.configs ?? []).find((c) => REDIRECTING_CONFIG.test(c.split("=")[0]));
    if (risky) return { kind: "unknown", reason: `git -c ${risky.split("=")[0]}, which can send the push elsewhere` };
    const repo = repoAt(dir);
    if (!repo) return { kind: "unknown", reason: `${dir} is not in a git repository git can read` };
    const base = { dir, repo: repo.top };
    if (samePath(repo.common, project.common)) {
      return checked({ ...base, kind: "project", qaDir: matchingFolder(repo.top, project.top, rootDir), why: "this project's repo" });
    }
    const targets = p.git ? pushTargets(p.git.args) : [];
    if (targets === null) return { kind: "unknown", reason: "the push names its repository with a value known only at run time" };
    const remotes = remotesOf(repo.top);
    if (!remotes) return { kind: "unknown", reason: `the remotes of ${repo.top} could not be read` };
    const urls = targets.filter((t) => !remotes.names.has(t));
    // A URL given on the command line goes through insteadOf and pushInsteadOf too, which only git applies.
    if (urls.length && runGit(repo.top, ["config", "--get-regexp", "^url\\..*\\.(push)?insteadof$"]) !== "") {
      return { kind: "unknown", reason: "the push names a URL and git config rewrites URLs (insteadOf)" };
    }
    const keys = [...remotes.keys, ...urls.map((t) => remoteKey(t, dir))];
    if (keys.some((k) => projectKeys.has(k))) {
      return checked({ ...base, kind: "shared", qaDir: matchingFolder(repo.top, project.top, rootDir), why: `${repo.top} shares a remote with this project` });
    }
    if (existsSync(join(repo.top, ".devote-kit-version")) && hasQa(repo.top)) {
      return { ...base, kind: "kit", qaDir: repo.top, why: `${repo.top} has the kit, so its own qa applies` };
    }
    return { ...base, kind: "other" };
  }
}
