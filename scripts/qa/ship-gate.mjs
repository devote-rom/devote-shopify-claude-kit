// Ship gate: what Claude may and may not do with a client's Shopify store.
//
// Wired as a PreToolUse hook on Bash and PowerShell (see .claude/settings.json). Reads the hook
// payload on stdin and enforces four rules:
//
//   1. PUBLISH: Claude never publishes a theme, never pushes to the live theme,
//      and never deletes one. The client publishes their own shopfront. The one
//      exception: on a development store (Shopify says so, scripts/dev-store.mjs)
//      publishing and live pushes are allowed. Deleting a theme never is. Pulling
//      from live is allowed when the theme folders have no uncommitted changes.
//
//   2. MERCHANT FILES: a theme push must not carry config/settings_data.json or
//      templates/*.json unless the command names them. Those hold what the
//      merchant arranged in the theme editor, and a stale copy silently reverts
//      their homepage with nothing in the CLI output to say so.
//
//   3. MERGE: a merge is what reaches the staging theme, so Claude may do it only
//      for a change whose claim to work can be checked without a person: checks
//      green, a preview link and two viewport widths for anything that renders,
//      and a "Code review: /code-review high" line in the PR body.
//
//   4. PUSH: git push must pass "npm run qa" first. A gate, not a block: pushing
//      is Claude's to do, it just has to be green. Bypass: SKIP_QA=1, in front of the
//      push (SKIP_QA=1 git push), exported before it (export SKIP_QA=1 && git push) or in
//      the environment. A push in another repo is that repo's
//      to gate, but only when the command is nothing but plain cd and git steps (a git step's
//      output may go through 2>&1 and | tail or | head) and the repo shares neither the
//      project's .git folder nor any of its remotes.
//
//   6. CHECKS HOLD: Claude never accepts its own screenshots (npm run visual -- --approve, or
//      copying into design/visual-baseline/) and never writes .qa-pass.json, the record that
//      every check passed, or design/check-ledger.json, the record of which pages each walk
//      passed on. Only a deploy writes them; approve and release require the QA pass.
//
//   5. APPROVAL: only a person approves work for the live theme (npm run approve,
//      run in their own terminal after checking the review link). Claude never runs
//      it and never writes .release-approval.json. Also wired on Write and Edit.
//      With a person's approval, `npm run release` (scripts/release.mjs) is the one
//      route onto a real store's live theme, keeping its theme id.
//
// Rule 1 has no escape hatch a person or Claude can set. Every other rule here has
// one, because an unbypassable guard that fires on legitimate work gets torn out.
// Rule 1 is different: it is a standing instruction about somebody else's
// shopfront, and the bypass is that a person publishes. The development-store
// exception is not an escape hatch: it is read from Shopify, so nothing in the
// repo or the command can claim it.
//
// Claude Code hooks only see Claude Code's own tool calls. What a developer runs
// in their own terminal goes through .git/hooks/pre-push instead.
import { execSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, relative, resolve, sep as pathSep } from "node:path";
import { checkStore, storesInCommand } from "../dev-store.mjs";
import { gitBashPath, isMain } from "../platform.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Deliberately broad: any route to publishing, overwriting or deleting a theme on
// a real store. Read-only theme commands (list, pull, check, info, open) and
// "push --unpublished" stay allowed. A pull from the live theme is caught here too,
// because it writes live's files over the repo's; isLivePullOnly lets it through
// when the theme folders have nothing uncommitted to lose.
// A "!" in front is a git alias running a shell command (alias.x=!shopify theme publish).
// A path in front (./node_modules/.bin/shopify, C:/.../shopify.cmd) still runs the CLI.
const CLI = String.raw`(?:^|[;&|\x60({!/]|\s)(?:npx\s+|pnpm\s+dlx\s+|bunx\s+|yarn\s+)?shopify(?:\.(?:cmd|exe|ps1))?\s+theme\s+`;
const PUBLISH = new RegExp(CLI + String.raw`(?:publish|delete)\b|--live\b|--allow-live\b`);
// The short and less obvious spellings, which until 1.10.0 went through: push -l (--live),
// -a (--allow-live) and -p or --publish (publishes the theme it pushed), dev -a, and pull -l.
// Any single-dash flag group holding one of those letters counts, which fails toward blocking.
const REST = String.raw`(?:[^;&|\x60\n]*\s)?`;
const SHORT_LIVE = new RegExp(CLI + String.raw`(?:push\s${REST}(?:--publish\b|-[a-zA-Z]*[lap])|dev\s${REST}-[a-zA-Z]*a|pull\s${REST}-[a-zA-Z]*l)`);
// --environment reads its flags from shopify.theme.toml, where live, allow-live and publish can be set.
const USES_ENVIRONMENT = new RegExp(CLI + String.raw`(?:push|dev|pull)\s${REST}(?:--environment\b|-[a-zA-Z]*e\b)`);
const TOML_GOES_LIVE = /^\s*(?:live|allow-live|allow_live|publish)\s*=\s*true\b/m;

const THEME_PUSH = new RegExp(CLI + String.raw`push\b`);
const THEME_PULL = new RegExp(CLI + String.raw`pull\b`);
const OTHER_THEME_WRITE = new RegExp(CLI + String.raw`(?:push|publish|delete|dev|rename)\b`);
const MERGE = /(?:^|[;&|]\s*)gh\s+pr\s+merge\b/;
// Only git's own options may sit between git and push (git -C dir push). Any other word is a
// subcommand, so git stash push is a stash, not a push.
// A value may be quoted or hold escaped spaces (git -C a\ b push). An option not listed here may
// take one value, so a new option before push still leaves a push (fails toward checking).
const OPT_VALUE = String.raw`(?:"[^"]*"|'[^']*'|(?:\\.|[^\s\\])+)`;
const GIT_VALUELESS = String.raw`(?:-p|-P|--paginate|--no-pager|--bare|--no-replace-objects|--no-lazy-fetch|--no-optional-locks|--no-advice|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--exec-path|--html-path|--man-path|--info-path)`;
const GIT_WITH_VALUE = String.raw`(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env|--super-prefix|--list-cmds|--attr-source)`;
const GIT_OPTIONS = String.raw`(?:` +
  GIT_WITH_VALUE + String.raw`(?:\s+|=)` + OPT_VALUE + String.raw`\s+|` +
  GIT_VALUELESS + String.raw`(?:=` + OPT_VALUE + String.raw`)?\s+|` +
  String.raw`(?!` + GIT_VALUELESS + String.raw`[\s=])--?[A-Za-z][\w-]*(?:=` + OPT_VALUE + String.raw`)?\s+(?:(?!-)` + OPT_VALUE + String.raw`\s+)?` +
  String.raw`)*`;
// An environment prefix (GIT_SSH_COMMAND=... git push) is still a push, and so is one run through
// env, command or sudo, with their own options and env's assignments. Group 1 is the prefix.
// command takes only -p here: command -v and -V name a program, they do not run it.
const ASSIGNMENT = String.raw`[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S*)\s+`;
const WRAPPER = String.raw`(?:(?:env|sudo)\s+(?:(?:-[uUgCDhpSrt]|--(?:user|group|unset|chdir|split-string))(?:\s+|=)(?:"[^"]*"|'[^']*'|\S+)\s+|--?[A-Za-z][\w-]*(?:=\S+)?\s+|--\s+)*|command\s+(?:-p\s+)*)`;
const PUSH_STEP = new RegExp(String.raw`^\s*((?:` + ASSIGNMENT + "|" + WRAPPER + String.raw`)*)git\s+` + GIT_OPTIONS + String.raw`push\b`);

/**
 * Empty every quoted string: '...' and "..." become '' and "".
 *
 * Quoted text is an argument (a grep pattern, a commit message), so a "| git push" inside one is
 * data, not a step (27 Nov 2026: a grep for that phrase was denied as a push). An unterminated
 * quote keeps the rest of the command as it is, which fails toward blocking.
 */
export function withoutQuotedText(command) {
  let out = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\") { out += command.slice(i, i + 2); i++; continue; }
    if (c !== "'" && c !== '"') { out += c; continue; }
    let j = i + 1;
    while (j < command.length && command[j] !== c) j += c === '"' && command[j] === "\\" ? 2 : 1;
    if (j >= command.length) return out + command.slice(i);
    out += c + c;
    i = j;
  }
  return out;
}

// Quotes and heredoc bodies are dropped only when no shell is invoked: a shell runs what they hold.
const pushText = (command) => (SHELL_INVOKED.test(command) ? command : withoutQuotedText(withoutHeredocBodies(command)));

function pushSteps(command) {
  return steps(pushText(command)).map((s) => s.match(PUSH_STEP)).filter(Boolean);
}

export function isGitPush(command) {
  return pushSteps(command).length > 0;
}

const EXPORTS_SKIP_QA = /^\s*export\s+SKIP_QA=1\s*$/;
const SAME_SHELL = new Set(["&&", ";", "\n"]);
// Another SKIP_QA, sudo or an env option (-i, -u) between SKIP_QA=1 and git can drop or change it.
const DROPS_SKIP_QA = /SKIP_QA|\bsudo\b|\benv\s+-/;
const CARRIES_SKIP_QA = new RegExp(String.raw`(?:^|\s)SKIP_QA=1\s(?![^]*(?:${DROPS_SKIP_QA.source}))`);

/** Whether step i is export SKIP_QA=1 on its own between &&, ; or newlines: not piped, backgrounded or substituted. */
const exportsSkipQa = (parts, i) =>
  EXPORTS_SKIP_QA.test(parts[i]) && (i === 0 || SAME_SHELL.has(parts[i - 1])) && SAME_SHELL.has(parts[i + 1]);

/**
 * Whether every push in the command carries SKIP_QA=1, the bypass the deny message offers: in front
 * of it (SKIP_QA=1 git push), or exported by an earlier step (export SKIP_QA=1 && git push). Until
 * 1.10.2 a prefixed push was not read as a push at all; once it was, the gate only looked at its own
 * environment, which Claude cannot set. An export reached through && holds only along unbroken &&:
 * a failed step before it skips it, and a ; or || after that still runs the push. It ends at a later
 * step naming SKIP_QA, is not read when a shell is invoked (quoted text may be what runs), and does
 * not reach a push through sudo or env -i or -u.
 */
export function skipsQa(command) {
  const parts = stepsAndBreaks(pushText(command));
  const readsExports = !SHELL_INVOKED.test(command);
  let exported = false;
  let onlyAlongAnd = false;
  let pushes = 0;
  for (let i = 0; i < parts.length; i += 2) {
    if (onlyAlongAnd && parts[i - 1] !== "&&") exported = false;
    const push = parts[i].match(PUSH_STEP);
    if (!push) {
      if (parts[i].includes("SKIP_QA")) {
        exported = readsExports && exportsSkipQa(parts, i);
        onlyAlongAnd = parts[i - 1] === "&&";
      }
      continue;
    }
    pushes++;
    const inherited = exported && !DROPS_SKIP_QA.test(push[1]);
    if (!CARRIES_SKIP_QA.test(` ${push[1]}`) && !inherited) return false;
  }
  return pushes > 0;
}

/** Steps split at control operators outside quotes, each with the operator that led into it. */
function stepsWithSeparators(command) {
  const out = [];
  let text = "";
  let sep = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "\\") { text += command.slice(i, i + 2); i++; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < command.length && command[j] !== c) j += c === '"' && command[j] === "\\" ? 2 : 1;
      text += command.slice(i, j + 1);
      i = j;
      continue;
    }
    const two = command.slice(i, i + 2);
    const redirect = c === "&" && command[i - 1] === ">"; // 2>&1 duplicates a stream, it does not background
    const op = ["&&", "||", "$("].includes(two) ? two : ";&|\n`()".includes(c) && !redirect ? c : null;
    if (!op) { text += c; continue; }
    out.push({ sep, text });
    text = "";
    sep = op;
    i += op.length - 1;
  }
  out.push({ sep, text });
  return out;
}

/**
 * The words of one step as the shell would pass them, or null for a word whose value is only known
 * at run time ($VAR, a glob, ~user). Returns null for the whole step on an unterminated quote.
 */
function shellWords(text) {
  const words = [];
  let word = null;
  let dynamic = false;
  const end = () => { if (word !== null) words.push(dynamic ? null : word); word = null; dynamic = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) { end(); continue; }
    const starting = word === null;
    word ??= "";
    if (c === "\\") { word += text[++i] ?? ""; continue; }
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) return null;
      word += text.slice(i + 1, j);
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\" && '"\\$`'.includes(text[j + 1] ?? "")) { word += text[j + 1]; j += 2; continue; }
        if (text[j] === "$" || text[j] === "`") dynamic = true;
        word += text[j++];
      }
      if (j >= text.length) return null;
      i = j;
      continue;
    }
    if (c === "~" && starting && /^(?:\/|\s|$)/.test(text.slice(i + 1))) { word += homedir(); continue; }
    if ("$`*?[{~".includes(c)) dynamic = true;
    word += c;
  }
  end();
  return words;
}

const lowerOnWindows = (s) => (process.platform === "win32" ? s.toLowerCase() : s);

/** An existing directory's real path, or null. A relative path needs a known starting folder. */
function realDir(path, from) {
  if (path === null) return null;
  const native = gitBashPath(path);
  if (!isAbsolute(native) && from === null) return null;
  try {
    const real = realpathSync.native(from === null ? native : resolve(from, native));
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
}

// The other-repo exemption trusts one shape only: steps joined by &&, ; or newlines, each a plain
// cd/pushd to a literal folder or a plain git command. A comment, pipe, subshell, brace, redirect,
// expansion, assignment or any other command anywhere and the push stays gated (30 Nov 2026: a
// review moved the push back into the project through each of those).
const NOT_PLAIN = /[#|&(){}<>$`*?[\]!]/;
const PLAIN_SEPARATORS = new Set(["", "&&", ";", "\n"]);
const PLAIN_GIT = new Set(["push", "status", "log", "diff", "show", "fetch", "add", "commit"]);
// A git step may end in 2>&1 and pipe into one tail or head with a line count (7 Dec 2026: the usual
// `git push 2>&1 | tail -8` kept another repo's push gated by the theme's qa). Those only read what
// git prints. Never after a cd: a cd in a pipeline runs in a subshell and moves nothing.
const MERGES_STDERR = /(?<!\\)\s2>&1\s*$/;
const isOutputFilter = ([cmd, ...args]) => (cmd === "tail" || cmd === "head") &&
  (args.length === 0 || (args.length === 1 && /^-n?\d+$/.test(args[0])) || (args.length === 2 && args[0] === "-n" && /^\d+$/.test(args[1])));

/**
 * A literal folder for cd or git -C. For cd, a bare relative name may be found through CDPATH
 * instead, so only absolute, ~, ./ and ../ forms are read.
 */
function plainDir(word, from, viaCd) {
  if (!word || word.startsWith("-")) return null;
  if (viaCd && !isAbsolute(gitBashPath(word)) && !/^\.\.?(?:[\\/]|$)/.test(word)) return null;
  return realDir(word, from);
}

/** A git step in the plain shape: { push, dir, args }, or null when it is not one. */
function plainGit(args, dir) {
  let at = dir;
  let i = 0;
  for (; args[i] === "-C" || args[i] === "--no-pager"; i++) {
    if (args[i] === "-C" && (at = plainDir(args[++i], at, false)) === null) return null;
  }
  if (!PLAIN_GIT.has(args[i])) return null;
  if (args[i] !== "push") return { push: false };
  return at === null ? null : { push: true, dir: at, args: args.slice(i + 1) };
}

/** Every push of a command in the plain shape, with its folder and arguments; null for any other command. */
function plainPushes(command, cwd, env) {
  if (env.GIT_DIR || env.GIT_WORK_TREE) return null;
  const cmd = command.replace(/(?<!\\)((?:\\\\)*)\\\r?\n/g, "$1 ");
  let dir = cwd ? realDir(cwd, null) : null;
  const pushes = [];
  let afterGit = false;
  for (const { sep, text } of stepsWithSeparators(cmd)) {
    const plain = text.replace(MERGES_STDERR, "");
    const redirected = plain !== text;
    const words = NOT_PLAIN.test(withoutQuotedText(plain)) ? null : shellWords(plain);
    if (words === null || words.includes(null)) return null;
    if (sep === "|") {
      if (!afterGit || redirected || !isOutputFilter(words)) return null;
      afterGit = false;
      continue;
    }
    afterGit = false;
    if (!PLAIN_SEPARATORS.has(sep)) return null;
    if (words.length === 0) { if (redirected) return null; continue; }
    const [first, ...rest] = words;
    if (first === "cd" || first === "pushd") {
      if (redirected || rest.length !== 1 || (dir = plainDir(rest[0], dir, true)) === null) return null;
      continue;
    }
    const step = first === "git" ? plainGit(rest, dir) : null;
    if (step === null) return null;
    if (step.push) pushes.push(step);
    afterGit = true;
  }
  return pushes;
}

const within = (child, parent) => {
  const rel = relative(parent, child);
  return !(rel === ".." || rel.startsWith(`..${pathSep}`) || isAbsolute(rel));
};

/** The nearest folder at or above dir holding a .git entry: the repo git would use there. */
function gitTop(dir) {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return null;
  }
}

/**
 * The repository's common .git directory for the repo git would use in dir: the same for a main
 * checkout and every one of its worktrees. undefined when there is no repo, null when a .git file
 * cannot be read as one.
 */
function commonGitDir(dir) {
  const top = gitTop(dir);
  if (top === null) return undefined;
  const dotGit = join(top, ".git");
  try {
    if (statSync(dotGit).isDirectory()) return realpathSync.native(dotGit);
    const line = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
    if (!line) return null;
    const gitDir = realpathSync.native(resolve(top, line[1]));
    const common = join(gitDir, "commondir");
    return existsSync(common) ? realpathSync.native(resolve(gitDir, readFileSync(common, "utf8").trim())) : gitDir;
  } catch {
    return null;
  }
}

/**
 * A remote as one comparable key: host/path for a URL or an scp address (case, a trailing / and
 * .git ignored), or path: plus the repo's common .git folder for a local path, so a clone made from
 * the project's folder matches the project.
 */
function remoteKey(value, base) {
  const v = value.trim().replace(/^"(.*)"$/, "$1");
  const tidy = (host, path) => `${host}/${path.replace(/^\/+/, "")}`.toLowerCase().replace(/\/+$/, "").replace(/\.git$/, "").replace(/\/+$/, "");
  const url = v.match(/^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]*)(?::\d*)?(\/.*)?$/i);
  if (url && url[1].toLowerCase() !== "file") return tidy(url[2], url[3] ?? "");
  const scp = !/^[A-Za-z]:[\\/]/.test(v) && v.match(/^(?:[^@/:]+@)?([^/:]+):(?!\/\/)(.*)$/);
  if (scp) return tidy(scp[1], scp[2]);
  const local = resolve(base, gitBashPath(v.replace(/^file:\/\//i, "")));
  const real = realDir(local, null);
  return `path:${lowerOnWindows((real && commonGitDir(real)) || real || local)}`;
}

/**
 * A repo's remote names and the keys of every url and pushurl; null when its config cannot be read
 * whole. An include, or a [url] section (insteadOf, pushInsteadOf), means git may push somewhere
 * the urls do not say, so that config is not read at all.
 */
function repoRemotes(common, base) {
  let text;
  try { text = readFileSync(join(common, "config"), "utf8"); } catch { return null; }
  if (/^\s*\[\s*(?:include|url[\s."\]])/im.test(text)) return null;
  const names = new Set();
  const keys = new Set();
  let remote = null;
  for (const line of text.split(/\r?\n/)) {
    const section = line.match(/^\s*\[\s*([^\]\s"]+)\s*(?:"((?:[^"\\]|\\.)*)")?\s*\]/);
    if (section) {
      const name = section[1].toLowerCase();
      remote = name === "remote" ? section[2] ?? null : name.startsWith("remote.") ? section[1].slice(7) : null;
      if (remote !== null) names.add(remote);
      continue;
    }
    const kv = remote !== null && line.match(/^\s*(?:url|pushurl)\s*=\s*(.*?)(?:\s+[;#].*)?\s*$/i);
    if (kv) keys.add(remoteKey(kv[1], base));
  }
  return { names, keys };
}

/** Whether a plain push lands in a repo that is not the project's, by folder, common .git folder and remote. */
function inAnotherRepo({ dir, args }, top, rootCommon, rootKeys) {
  const repo = gitTop(dir);
  const common = commonGitDir(dir);
  if (!repo || !common || within(dir, top) || within(top, dir) || within(top, repo)) return false;
  if (relative(common, rootCommon) === "") return false;
  const remotes = repoRemotes(common, repo);
  if (!remotes) return false;
  const targets = args.map((a) => a.replace(/^--repo=/, "")).filter((a) => !a.startsWith("-") && !remotes.names.has(a));
  return ![...remotes.keys, ...targets.map((t) => remoteKey(t, dir))].some((k) => rootKeys.has(k));
}

/**
 * Whether every push in the command runs in another repo, which gates its own pushes, not this
 * project's qa (30 Nov 2026: a push of a kit branch was denied with a brand theme's guard
 * failures). Only the plain shape counts (see NOT_PLAIN), and the other repo must be outside the
 * root, not hold it, not share its common .git folder (a worktree) and share no remote with it (a
 * clone). Anything it cannot read stays gated.
 */
export function pushesOutsideRoot(command, { root = ROOT, cwd, env = process.env } = {}) {
  const pushes = plainPushes(command, cwd, env);
  if (!pushes || pushes.length === 0 || pushes.length !== pushSteps(command).length) return false;
  const top = realDir(root, null);
  const rootCommon = top && commonGitDir(top);
  const rootRemotes = rootCommon && repoRemotes(rootCommon, top);
  if (!rootRemotes) return false;
  const rootKeys = new Set([...rootRemotes.keys, `path:${lowerOnWindows(rootCommon)}`]);
  return pushes.every((p) => inAnotherRepo(p, top, rootCommon, rootKeys));
}

// A shell in command position. If one is present, every character of the command
// (heredoc bodies included) can still be executed, so the no-bypass rule keeps
// reading the whole string.
// PowerShell's own (iex, a nested powershell -c, cmd /c) count only where a command starts, so the
// words in prose do not.
const SHELL_INVOKED = /(?:^|[;&|`(]|\s)(?:sh|bash|zsh|dash|ksh|eval|xargs|env)(?:\s|$)|(?:^|[;&|({]\s*)(?:iex|invoke-expression|start-job|(?:pwsh|powershell)(?:\.exe)?\s+-|cmd(?:\.exe)?\s+\/{1,2}[ck])/;

/**
 * Drop heredoc bodies from a command.
 *
 * A heredoc body is stdin handed to a program, not shell for the shell to run, so
 * prose inside one is data. Without this, a "gh pr create -F -" whose body quotes
 * the live flag while explaining why nobody may use it gets denied as though it
 * were a publish.
 *
 * Only used when no shell is being invoked: a shell fed a heredoc really does
 * execute that body, so those stay checked in full. Where a line opens more than
 * one heredoc only the first terminator is tracked, so the later body survives
 * into the tested string. That fails toward blocking, which is the right way to
 * be wrong.
 */
export function withoutHeredocBodies(command) {
  const kept = [];
  let terminator = null;
  for (const line of command.split("\n")) {
    if (terminator !== null) {
      if (line.trim() === terminator) terminator = null;
      continue;
    }
    kept.push(line);
    const opener = line.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_-]*)\1/);
    if (opener) terminator = opener[2];
  }
  return kept.join("\n");
}

export function executablePart(command) {
  return SHELL_INVOKED.test(command) ? command : withoutHeredocBodies(command);
}

// PowerShell cmdlets (and their aliases) that write a file, as the bash program the rules know.
const PS_AT_COMMAND = String.raw`(^|[;&|\n({]\s*)`;
const PS_WRITERS = [
  [String.raw`copy-item|cpi|copy|xcopy|robocopy|expand-archive`, "cp"],
  [String.raw`move-item|mi|move|rename-item|rni|ren`, "mv"],
  [String.raw`set-content|sc|add-content|ac|out-file|tee-object|invoke-webrequest|iwr|invoke-restmethod|irm`, "tee"],
  [String.raw`new-item|ni`, "touch"],
].map(([names, as]) => [new RegExp(PS_AT_COMMAND + String.raw`(?:${names})(?=\s|$)`, "g"), `$1${as}`]);
// The word where a command starts, with quoted text matched first so that a ; or ( inside a string
// (code in node -e) is passed over.
const PS_COMMAND_WORD = new RegExp(String.raw`('[^']*'|"(?:\\.|[^"\\])*")|` + PS_AT_COMMAND + String.raw`([^\s;&|(){}'"]+)`, "g");

/**
 * A command from Claude Code's PowerShell tool, rewritten so the bash-shaped rules read it as
 * PowerShell runs it. Wired on Bash only, every rule missed that tool on Windows (Dec 2026).
 *
 * - A here-string (@'...'@, @"..."@) is one quoted string: its body loses the quote marks it may hold.
 * - A backslash is a plain character (a path separator), so it becomes / and escapes nothing.
 * - The backtick is PowerShell's escape and line continuation, so it becomes the backslash.
 * - Command names are not case-sensitive and may carry .cmd or .exe, so the word where a command
 *   starts is lowercased, as is shopify anywhere, and the suffix is dropped from the programs the
 *   rules name. Arguments keep their case: flags, branch names and code are case-sensitive.
 * - $env:SKIP_QA='1' on its own is the bypass bash spells export SKIP_QA=1.
 * - Copy-Item, Set-Content, Out-File and the like are read as cp, tee and touch.
 *
 * ; | && || and newlines separate steps as in bash, and the & call operator splits like a step break.
 */
export function fromPowerShell(command) {
  let c = String(command)
    .replace(/@(['"])[ \t]*\r?\n([^]*?)\r?\n\1@/g, (_, q, body) => q + body.replaceAll(q, "") + q)
    .replace(/\\/g, "/")
    .replace(/`/g, "\\")
    .replace(PS_COMMAND_WORD, (all, quoted, at, word) => (quoted ? all : at + word.toLowerCase()))
    .replace(/\bshopify\b/gi, "shopify")
    .replace(/\b(shopify|npx|npm|pnpm|yarn|bunx|git|node|gh)\.(?:cmd|exe|ps1|bat)\b/gi, (_, name) => name.toLowerCase());
  for (const [re, as] of PS_WRITERS) c = c.replace(re, as);
  return c
    .replace(/\$env:skip_qa\s*=\s*(['"]?)1\1(?=[ \t]*(?:;|\r?\n|&&|$))/gi, "export SKIP_QA=1")
    .replace(/skip_qa/gi, "SKIP_QA");
}

/** Whether an environment in shopify.theme.toml turns on live, allow-live or publish. */
function tomlGoesLive(root) {
  try { return TOML_GOES_LIVE.test(readFileSync(join(root, "shopify.theme.toml"), "utf8")); }
  catch { return false; } // no toml: the CLI refuses an unknown environment itself
}

function stepGoesLive(step, root) {
  return PUBLISH.test(step) || SHORT_LIVE.test(step) || (USES_ENVIRONMENT.test(step) && tomlGoesLive(root));
}

// A backslash at the end of a line continues the command, so join those first: otherwise a flag on
// the next line is a step of its own and the short-flag check never sees it with its push.
const joinContinuations = (cmd) => cmd.replace(/(?<!\\)((?:\\\\)*)\\\r?\n/g, "$1 ");
const STEP_BREAK = /&&|\|\||[;&|\n`]|\$\(/;
const steps = (cmd) => joinContinuations(cmd).split(STEP_BREAK);
// The same steps with the separator between each pair kept: [step, separator, step, ...].
const stepsAndBreaks = (cmd) => joinContinuations(cmd).split(new RegExp(`(${STEP_BREAK.source})`));

// Programs that only read the quoted text they are given: a grep pattern, an echo, a commit message,
// a PR body. rg reads a --pre program, so rg with --pre is not one of them.
const READS_TEXT_ONLY = /^\s*(?:(?:grep|egrep|fgrep|echo|printf|select-string|sls|write-output|write-host)\s|rg\s(?![^]*--pre\b)|git\s+(?:commit|log)\s|gh\s+(?:pr|issue)\s+(?:create|edit|comment)\s)/;
const TEXT_FILTER = /^\s*(?:head|tail|wc)(?:\s+-?\w+)*\s*$/;
// Where this scanner and bash could split quotes differently ($'...' escapes a quote, a # comment
// ends at the line), or where text could be run ($(...), `...`), nothing counts as data.
const QUOTES_UNSURE = /\$'|#|\$\(|`/;

/**
 * The command with every quoted string emptied, when the whole command is nothing but programs that
 * only read text (READS_TEXT_ONLY), joined by &&, ;, || or newlines, each piping only into head, tail
 * or wc, with no redirect but 2>&1 and no brace, subshell or comment. Then no quoted text can reach
 * anything that runs it. null for any other command.
 */
function readsTextOnly(cmd) {
  if (QUOTES_UNSURE.test(cmd)) return null;
  let out = "";
  for (const { sep, text } of stepsWithSeparators(cmd)) {
    const body = text.replace(MERGES_STDERR, "");
    const bare = withoutQuotedText(body);
    if (/[<>{}]/.test(bare)) return null;
    if (sep === "|") {
      if (body !== text || !TEXT_FILTER.test(body)) return null;
    } else if (!["", "&&", "||", ";", "\n"].includes(sep) || (bare.trim() && !READS_TEXT_ONLY.test(body))) {
      return null;
    }
    out += sep + bare;
  }
  return out;
}

/**
 * The command as rule 1 reads it: as bash runs it. Quote marks and backslashes are dropped, because
 * "shopify" theme publish and shopify theme push '-l' run all the same. A command that only searches
 * or prints text has its quoted text dropped whole, so a grep for the live pull is not a pull
 * (2 Dec 2026: one was refused as a publish).
 */
export function rule1Text(command) {
  const cmd = joinContinuations(executablePart(command));
  return (readsTextOnly(cmd) ?? cmd).replace(/["'\\]/g, "");
}

// theme dev never uploads locales/*.json (.shopifyignore lists them), so every key a build adds shows
// "Translation missing" on the dev theme (1 Dec 2026). Not a deny: the gate says how to send them.
const THEME_DEV = new RegExp(CLI + String.raw`dev\b`);
export const startsThemeDev = (command) => steps(rule1Text(command)).some((s) => THEME_DEV.test(s));
export const THEME_DEV_NOTE = "shopify theme dev does not sync locales/*.json, so new text keys show \"Translation missing\" " +
  "on the dev theme: send them with npm run dev:locales -- --theme <dev theme id>.";

export function isPublish(command, { root = ROOT } = {}) {
  return steps(rule1Text(command)).some((s) => stepGoesLive(s, root));
}

/**
 * Whether every step that touches the live theme is a pull from it, and nothing pushes, publishes,
 * deletes or allows live. A pull only reads live, so it is the Live Sync a task starts with, and
 * Claude may run it (Rom, 25 Nov 2026: Claude kept stopping for a person to run the pull).
 */
export function isLivePullOnly(command, { root = ROOT } = {}) {
  const live = steps(rule1Text(command)).filter((s) => stepGoesLive(s, root));
  return live.length > 0 && live.every((s) => THEME_PULL.test(s) && !OTHER_THEME_WRITE.test(s) && !/--allow-live\b|--publish\b/.test(s));
}

const THEME_FOLDERS = ["sections", "snippets", "blocks", "layout", "assets", "config", "templates", "locales"];

/**
 * Uncommitted changes in the theme folders, which a live pull would write over.
 * @returns {{ files: string[], error?: string }}
 */
export function themeFoldersDirty({ root = ROOT, status } = {}) {
  try {
    const out = status ? status() : execSync(`git status --porcelain -- ${THEME_FOLDERS.join(" ")}`, { cwd: root, encoding: "utf8", stdio: "pipe" });
    return { files: out.split("\n").filter((l) => l.trim()).map((l) => l.slice(3)) };
  } catch (e) {
    return { files: [], error: String(e.message).split("\n")[0] };
  }
}

const THEME_DELETE = new RegExp(CLI + String.raw`delete\b`);

/**
 * Whether a publish or live push may go ahead: only on a development store, as Shopify reports
 * it. Every publishing step in the command must name its store with --store, because a bare one
 * goes to whatever store the CLI last used, which is not knowable here. Deleting a theme is never
 * allowed. "check" is injectable for the tests.
 * @returns {{ allow: boolean, reason: string }}
 */
export function publishVerdict(command, { check = checkStore, root = ROOT } = {}) {
  const cmd = rule1Text(command);
  if (THEME_DELETE.test(cmd)) return { allow: false, reason: "it deletes a theme, which is never allowed, development store or not" };
  const live = steps(cmd).filter((step) => stepGoesLive(step, root));
  const stores = new Set();
  for (const step of live) {
    const named = storesInCommand(step);
    if (!named.length) return { allow: false, reason: "the command does not name its store with --store, so it cannot be checked as a development store" };
    named.forEach((s) => stores.add(s));
  }
  if (!stores.size) return { allow: false, reason: "no store could be read from the command" };
  for (const store of stores) {
    const r = check(store);
    if (r.error) return { allow: false, reason: `could not confirm ${store} is a development store (${r.error})` };
    if (!r.dev) return { allow: false, reason: `${store} is not a development store (Shopify says type: ${r.type ?? "none, a store we collaborate on"})` };
  }
  return { allow: true, reason: `${[...stores].join(", ")} ${stores.size > 1 ? "are development stores" : "is a development store"}` };
}

/**
 * Whether a command pushes editor-owned JSON directly: a theme push that names such files in
 * --only, or pushes a different folder with --path.
 * @param {string} cmd
 */
export function pushesEditorFilesDirectly(cmd) {
  const body = withoutHeredocBodies(cmd);
  if (!/\bshopify\s+theme\s+push\b/.test(body)) return false;
  if (/--path(=|\s)/.test(body)) return true;
  return /--only(=|\s+)['"]?(templates\/[^\s'"]*\.json|config\/settings_data\.json|sections\/[^\s'"]*\.json)/.test(body);
}

/**
 * Whether a theme push would carry the merchant's own files.
 *
 * Three ways to be safe, and the author has to have chosen one:
 *   - "--only <paths>": the push is scoped to what was named.
 *   - "--ignore" covering them on the command itself.
 *   - a .shopifyignore listing them, which is the setup this repo wants.
 *
 * Naming them in --only is the deliberate case (you pulled, you are pushing them
 * back) and is allowed. A bare theme push is the accident.
 */
export function pushesMerchantFiles(command, { root = ROOT } = {}) {
  const cmd = executablePart(command);
  if (!THEME_PUSH.test(cmd)) return false;

  const only = [...cmd.matchAll(/--only[= ]+((?:[^\s;&|]+\s*)+)/g)].map((m) => m[1]).join(" ");
  if (only.trim()) return false; // scoped: named paths are a deliberate choice either way

  if (/--ignore[= ]+[^\s;&|]*settings_data/.test(cmd)) return false;

  const ignoreFile = join(root, ".shopifyignore");
  if (existsSync(ignoreFile)) {
    try {
      if (/settings_data\.json|templates/.test(readFileSync(ignoreFile, "utf8"))) return false;
    } catch {
      /* unreadable: treat as absent, which fails toward blocking */
    }
  }
  return true;
}

// Every path whose change is visible to a shopper. Nearly all of a theme, which
// is correct: a theme PR that changed nothing visible is the rare one.
const RENDERS = /^(sections|snippets|templates|layout|blocks)\/|^assets\/.*\.(css|js|liquid)$|^locales\//;

/** Viewport widths named in the body, bounded to plausible screen sizes. */
export function verifiedWidths(body) {
  return new Set(
    [...body.matchAll(/\b(\d{3,4})\s*px\b/gi)]
      .map((m) => Number(m[1]))
      .filter((w) => w >= 320 && w <= 3840),
  );
}

/** A link to somewhere the change was actually running. */
export function previewLinked(body) {
  return /preview_theme_id=\d+|\.myshopify\.com|shopifypreview\.com/i.test(body);
}

/**
 * The code-review record a PR body must carry before it merges.
 *
 * The push hook's review agent reads one push's diff. A PR is often several
 * pushes and a rebase, so the whole thing is reviewed once more at the point it
 * lands. Like the widths above, this reads a claim rather than proving the review
 * ran: it exists so the step cannot be forgotten silently. Writing the line
 * without running the review is a lie in the PR body, not a gap in it.
 */
export const CODE_REVIEW =
  /^[ \t]*(?:[-*][ \t]+)?\**Code review:?\**[ \t]*`?\/code-review[ \t]+(high|xhigh|max|ultra)\b/im;

export function codeReviewRecorded(body) {
  return CODE_REVIEW.test(body);
}

const CHECK_OK = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);

/**
 * Whether Claude may merge this PR, given what GitHub reports about it.
 *
 * Pure, so the awkward combinations are answerable in a test rather than by
 * opening real pull requests. "checks" is the statusCheckRollup: anything not
 * SUCCESS/SKIPPED/NEUTRAL counts against, still-running included, because "green
 * so far" is not green.
 */
export function mergeVerdict({ files = [], body = "", checks = [] } = {}) {
  // A pull request always changes something. An empty list means the lookup told
  // us nothing, and nothing is not a pass.
  if (files.length === 0) {
    return { allow: false, reason: "GitHub reported no changed files for it, so there is nothing here to check" };
  }

  const visible = files.filter((f) => RENDERS.test(f));
  if (visible.length) {
    const shown = visible.slice(0, 3).join(", ") + (visible.length > 3 ? `, +${visible.length - 3} more` : "");

    if (!previewLinked(body)) {
      return {
        allow: false,
        reason:
          `it changes what a shopper sees (${shown}) and its body links no preview. ` +
          "Push to an unpublished theme, open the preview URL, and put it in the body",
      };
    }

    const widths = verifiedWidths(body);
    const narrow = [...widths].filter((w) => w < 768);
    const wide = [...widths].filter((w) => w >= 768);
    // Two widths, one of each kind. A change that looks right on a laptop and
    // collapses on a phone passes a one-width check, and most Shopify traffic is
    // the phone.
    if (!narrow.length || !wide.length) {
      const seen = widths.size ? `only ${[...widths].sort((a, b) => a - b).join("px, ")}px` : "no widths at all";
      return {
        allow: false,
        reason:
          `it changes what a shopper sees (${shown}) and its body names ${seen}. ` +
          "Look at the preview below 768px and above, and say so",
      };
    }
  }

  const unresolved = checks
    .map((c) => ({
      name: c.name ?? c.context ?? "check",
      state: String(c.conclusion || c.state || c.status || "").toUpperCase(),
    }))
    .filter((c) => !CHECK_OK.has(c.state));
  if (unresolved.length) {
    const shown = unresolved.map((c) => `${c.name}: ${c.state || "pending"}`).join(", ");
    return { allow: false, reason: `its checks are not all green (${shown})` };
  }

  if (!codeReviewRecorded(body)) {
    return {
      allow: false,
      reason:
        "its body has no code review line. Run the code review at high or above, fix " +
        "what it confirms, then record the level and the outcome in the body",
    };
  }

  return { allow: true };
}

// Rule 5: an approval is a person's. `npm run release` puts approved work on the live theme, and
// the approval is the only thing standing between a preview and customers, so Claude may never
// make one: not by running approve, not by writing the file it records (scripts/approval.mjs).
// A git step that only stages, commits or shows files, with no redirect or --output file, makes no approval: committing
// a kit update has to git add scripts/approve.mjs (26 Nov 2026).
const APPROVE = /(?:npm\s+run\s+approve\b|scripts\/approve\.mjs|release-approval)/;
// Only -C and --no-pager may come before the subcommand: -c, --config-env, --exec-path and the like
// can make git run a program (an alias, a pager), and so can config or a GIT_PAGER/GIT_CONFIG_*
// set by another step in the same command, so none of those leave the step exempt.
const GIT_READ_OR_STAGE = new RegExp(String.raw`^\s*git\s+(?:(?:-C\s+` + OPT_VALUE + String.raw`|--no-pager)\s+)*(?:add|commit|diff|show|log|status|blame)\b`);
const RUNS_A_PROGRAM = /alias\.|pager|--exec|GIT_CONFIG|GIT_EXEC_PATH|(?:^|[\s;&|(`])git\s(?:[^;&|\n]*\s)?config(?:\s|$)/i;
// A step that only reads and prints makes no approval either (Dec 2026: `grep -n codeHash
// scripts/approve.mjs` was denied). sed only in its print form, -n with line numbers, because its w
// and e commands write and run; rg not with --pre, which runs a program. PowerShell's own readers too.
// The sed form is the whole step: a second script (-e), a script file (-f) or -i after it writes or runs.
const READER = String.raw`(?:cat|head|tail|wc|diff|grep|egrep|fgrep|type|get-content|gc|select-string|sls)(?:\s|$)|rg\s(?![^]*--pre\b)|sed\s+-n\s+(['"]?)[\d,$]+p\1(?:\s+[^\s;{}-][^\s;{}]*)*\s*$`;
const READ_ONLY = new RegExp(String.raw`^\s*(?:${READER})`);
// What a reader may pipe into: other readers and filters that only print. Not sort: -o writes and
// --compress-program runs a program.
const PIPE_READER = new RegExp(String.raw`^\s*(?:${READER}|(?:cut|select-object|select|out-string|measure-object|sort-object)(?:\s|$))`);
// Text a step prints can still be run: by a shell or xargs, by $(...), `...` or <(...), or by a
// program it is piped into. So a reader is exempt only with none of those, piping into readers only.
// Outside quotes a reader step holds no redirect and no ( or {: in PowerShell (...), @(...) and
// { } run what they hold.
const RUNS_OUTPUT = /\$\(|`|<\(/;
const runsNothing = (s) => !/[>({]/.test(withoutQuotedText(s));
const pipesOnlyIntoReaders = (parts, i) => parts[i + 1] !== "|" ||
  (PIPE_READER.test(parts[i + 2] ?? "") && runsNothing(parts[i + 2]) && pipesOnlyIntoReaders(parts, i + 2));
// Folding stderr into stdout, or dropping it, writes no file.
const STDERR_ONLY = /(^|\s)2>(?:&1|\/dev\/null|\$null)(?=\s|$|[;&|])/g;

export function makesApproval(command) {
  const cmd = executablePart(command).replace(STDERR_ONLY, "$1");
  const scanned = (SHELL_INVOKED.test(command) ? cmd : withoutQuotedText(cmd)).replace(/--no-pager\b/g, "");
  const tainted = RUNS_A_PROGRAM.test(scanned);
  const outputRuns = SHELL_INVOKED.test(command) || RUNS_OUTPUT.test(cmd);
  const parts = stepsAndBreaks(cmd);
  const gitExempt = (s) => !tainted && GIT_READ_OR_STAGE.test(s) && !/>|--output\b/.test(s) && !RUNS_A_PROGRAM.test(s.replace(/--no-pager\b/g, ""));
  const readExempt = (s, i) => !outputRuns && READ_ONLY.test(s) && runsNothing(s) && pipesOnlyIntoReaders(parts, i);
  const asRun = (s) => s.replace(/\\(.)/g, "$1").replace(/["']/g, "");
  return parts.some((s, i) => i % 2 === 0 && APPROVE.test(asRun(s)) && !gitExempt(s) && !readExempt(s, i));
}
export function writesApprovalFile(filePath) {
  return /(^|\/)\.release-approval\.json$/.test(String(filePath || ""));
}

// Rule 6: the checks hold. A visual baseline is what a person accepted; the QA pass is what a full
// deploy proved. Claude making either would let unchecked work through approve and release.
const VISUAL_APPROVE = /(?:npm\s+run\s+visual\b[^;&|]*--approve\b|visual-walk\.mjs\b[^;&|]*--approve\b)/;
const BASELINE_WRITE = /(?:\b(?:cp|mv|rsync|ditto|install|ln|tee)\b[^;&|]*visual-baseline|>\s*\S*visual-baseline|(?:[Ww]rite[Aa]ll\w+|[Aa]ppend[Aa]ll\w+)[^;]*visual-baseline)/;
const PASS_WRITE = /(?:\b(?:cp|mv|rsync|ditto|install|ln|tee|touch|sed\s+-i|perl\s+-p?i)\b[^;&|]*\.qa-pass\.json|>\s*\S*\.qa-pass\.json|(?:writeFileSync|[Ww]rite[Aa]ll\w+|[Aa]ppend[Aa]ll\w+)[^;]*qa-pass|qa-pass\.mjs[^;&|]*writeQaPass)/;
const LEDGER_WRITE = /(?:\b(?:cp|mv|rsync|ditto|install|ln|tee|touch|sed\s+-i|perl\s+-p?i)\b[^;&|]*check-ledger\.json|>\s*\S*check-ledger\.json|(?:writeFileSync|[Ww]rite[Aa]ll\w+|[Aa]ppend[Aa]ll\w+)[^;]*check-ledger|check-ledger\.mjs[^;&|]*(?:writeLedger|recordPages))/;
export function bypassesChecks(command) {
  const c = executablePart(command);
  return VISUAL_APPROVE.test(c) || BASELINE_WRITE.test(c) || PASS_WRITE.test(c) || LEDGER_WRITE.test(c);
}
export function writesCheckRecord(filePath) {
  const f = String(filePath || "").replace(/\\/g, "/");
  return /(^|\/)\.qa-pass\.json$/.test(f) || /(^|\/)design\/visual-baseline\//.test(f) || /(^|\/)parity\/visual\/pending\.json$/.test(f) || /(^|\/)design\/check-ledger\.json$/.test(f);
}

export function mergeTargets(command) {
  return [...command.matchAll(/gh\s+pr\s+merge\s+(?:[^\s;&|]*\s+)*?(\d+)\b/g)].map((m) => m[1]);
}

/** Whether this repo actually has checks to run. */
export function hasQaScript({ root = ROOT } = {}) {
  try {
    return Boolean(JSON.parse(readFileSync(join(root, "package.json"), "utf8"))?.scripts?.qa);
  } catch {
    return false; // no package.json, or unreadable
  }
}

const allow = () => process.exit(0);
const deny = (reason) => {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }));
  process.exit(0);
};

// Only run the hook when executed as one. The rules above are importable so they
// can be tested without feeding this process a payload on stdin.
if (isMain(import.meta.url)) main();

function main() {
  let payload = "";
  try {
    payload = readFileSync(0, "utf8");
  } catch {
    allow(); // no stdin: not a hook invocation, do not get in the way
  }

  let command = "";
  let filePath = "";
  let cwd;
  try {
    const parsed = JSON.parse(payload);
    const input = parsed?.tool_input ?? {};
    command = input.command ?? "";
    if (parsed?.tool_name === "PowerShell") command = fromPowerShell(command);
    // A Windows path (D:\repo\.qa-pass.json) is read like a slash path by every rule below.
    filePath = String(input.file_path ?? input.notebook_path ?? "").replace(/\\/g, "/");
    cwd = typeof parsed?.cwd === "string" && parsed.cwd ? parsed.cwd : undefined;
  } catch {
    // An unparseable payload must not silently permit a publish. Fail closed on
    // the rule with no bypass; the push gate can fail open.
    deny(
      "Ship gate could not parse the hook payload, so it cannot confirm this is not a " +
      "theme publish. Blocked. Re-run the command on its own, or report this as a bug " +
      "in scripts/qa/ship-gate.mjs."
    );
  }

  // Rule 5 first: it applies to file edits as well as commands.
  if (writesApprovalFile(filePath) || makesApproval(command)) {
    deny(
      "BLOCKED. Only a person approves work for the live theme. They open the review link, " +
      "check the work, and run npm run approve -- --by \"Their name\" in their own terminal. " +
      "Claude never runs approve and never writes .release-approval.json.\n\n" +
      "Give them the review link and that command, and wait. Once they have approved, " +
      "npm run release is yours to run."
    );
  }
  if (writesCheckRecord(filePath) || bypassesChecks(command)) {
    deny(
      "BLOCKED. Claude never accepts its own screenshots and never writes the QA pass. " +
      "Changed pictures are approved by the person who approves the release (npm run approve " +
      "lists them and asks for --pictures-checked), .qa-pass.json is written only by a " +
      "full npm run deploy with every check green, and design/check-ledger.json only by deploy " +
      "as each walk passes (delete it to check every page again).\n\n" +
      "Run npm run deploy without --skip-walks or SKIP_QA, fix what fails, and give the person " +
      "the review link and the list of changed pictures."
    );
  }
  if (!command) allow();

  // Rule 1: Claude never publishes, overwrites or deletes a theme, except publishing or a live
  // push on a development store. The live theme changes through npm run release, after a person's
  // approval (rule 5).
  if (isPublish(command) && isLivePullOnly(command)) {
    // Reading live is allowed, but it writes live's files into the repo, so only over a clean tree.
    const dirty = themeFoldersDirty();
    if (dirty.error) deny(
      `Live pull blocked: could not read git status (${dirty.error}), so it is not known whether ` +
      "the pull would write over uncommitted work. Commit or stash, then pull again."
    );
    if (dirty.files.length) deny(
      "Live pull blocked: the theme folders have uncommitted changes the pull would write over:\n  " +
      dirty.files.slice(0, 15).join("\n  ") + (dirty.files.length > 15 ? `\n  and ${dirty.files.length - 15} more` : "") +
      "\n\nStash them first (git stash), pull, then git stash pop and merge. Or commit them. " +
      "Pushing to live, publishing and deleting stay blocked."
    );
    // clean: carry on to the rules below (a push in the same command is still checked)
  } else if (isPublish(command)) {
    // Allowed on a development store, and the rules below (merchant files, QA) still apply.
    const verdict = publishVerdict(command);
    if (!verdict.allow) deny(
      "BLOCKED. Claude does not publish, overwrite or delete a theme on a client's " +
      "store. The live theme is somebody's shopfront and the client decides when it " +
      `changes. Here, ${verdict.reason}.\n\n` +
      "Do not retry, do not reword the command, and do not look for another route to " +
      "the same effect. Push to an unpublished theme instead, hand over the preview " +
      "URL, and let them press publish. (On a development store, which Shopify must " +
      "confirm, publishing and live pushes are allowed. Deleting a theme never is.)\n\n" +
      "If you were only quoting the command inside a message or a file, put that text " +
      "in a heredoc body: those are not read as invocations."
    );
  }

  // Rule 2a: editor-owned files only ever travel through npm run deploy, which pulls first and
  // refuses to overwrite editor changes. Naming them in --only, or pushing from another folder
  // with --path, goes around .shopifyignore and around that check. On 30 Sep 2026 a homepage
  // template was pushed that way minutes after the client had edited it in the editor.
  if (pushesEditorFilesDirectly(command)) {
    deny(
      "Push blocked. Template and settings JSON (templates/*.json, config/settings_data.json, " +
      "sections/*.json) hold work people do in the theme editor. Push them only with " +
      "`npm run deploy -- --with-json`: it pulls the theme first and refuses if anyone has " +
      "edited it since your last sync. Do not push them from another folder or with --only."
    );
  }

  // Rule 2: a push must not carry the merchant's own files
  if (pushesMerchantFiles(command)) {
    deny(
      "Push blocked. This would upload config/settings_data.json and templates/*.json " +
      "along with your changes. Those files hold what the merchant arranged in the " +
      "theme editor, and pushing a stale copy silently reverts their homepage, their " +
      "colours and every section they moved. Nothing in the CLI output would say so.\n\n" +
      "Do one of these, then run it again:\n" +
      "  1. Add a .shopifyignore listing config/settings_data.json and templates/*.json " +
      "(the setup this repo wants, so nobody has to remember).\n" +
      "  2. Scope the push with --only, naming the files you changed.\n" +
      "  3. If pushing those files IS the change, pull them first, then name them " +
      "explicitly with --only."
    );
  }

  // Rule 3: only merges Claude can vouch for
  if (MERGE.test(executablePart(command))) {
    const targets = mergeTargets(executablePart(command));
    const pr = targets[0];
    if (!pr) {
      deny(
        "Merge blocked. No PR number in the command, so the gate cannot tell which " +
        "pull request this is. Pass one explicitly."
      );
    }
    if (new Set(targets).size > 1) {
      deny(
        `Merge blocked. This command merges more than one pull request (${[...new Set(targets)].join(", ")}). ` +
        "The gate checks each PR individually, so run them as separate commands."
      );
    }

    let meta;
    try {
      const raw = execSync(`gh pr view ${pr} --json files,body,statusCheckRollup`, {
        cwd: ROOT,
        encoding: "utf8",
        stdio: "pipe",
      });
      meta = JSON.parse(raw);
    } catch (e) {
      deny(
        `Merge blocked. Could not read PR ${pr} to check it against the merge rule: ` +
        `${String(e.message).split("\n")[0]}\n\nBeing unable to check is not permission to proceed.`
      );
    }

    const verdict = mergeVerdict({
      files: (meta.files ?? []).map((f) => f.path),
      body: meta.body ?? "",
      checks: meta.statusCheckRollup ?? [],
    });

    if (!verdict.allow) {
      deny(
        `Merge blocked. Claude may not merge PR ${pr}, because ${verdict.reason}.\n\n` +
        "Do not reword the command, and do not merge through another route. Every " +
        "reason above is work this session can do: do the missing part, then run the " +
        "merge again. It is not a reason to hand the merge to somebody else."
      );
    }
  }

  // Rule 4: pushes must be green
  if (!isGitPush(command)) {
    if (startsThemeDev(command)) {
      process.stdout.write(JSON.stringify({ systemMessage: THEME_DEV_NOTE }));
      process.exit(0);
    }
    allow();
  }
  if (pushesOutsideRoot(command, { cwd })) {
    process.stdout.write(JSON.stringify({
      systemMessage: "Push runs outside this project, so this project's npm run qa does not apply to it.",
    }));
    process.exit(0);
  }
  if (process.env.SKIP_QA === "1" || skipsQa(command)) {
    process.stdout.write(JSON.stringify({
      systemMessage: "Pre-push checks SKIPPED (SKIP_QA=1): pushing unchecked.",
    }));
    process.exit(0);
  }

  // No qa script means no checks to run, and a missing check must not report a
  // pass. Allow the push, say plainly that nothing was verified. Blocking here
  // instead would stop every push in a repo nobody has set the scripts up in,
  // which is how a gate gets removed.
  if (!hasQaScript()) {
    process.stdout.write(JSON.stringify({
      systemMessage:
        "No `qa` script in package.json, so NOTHING WAS CHECKED before this push. " +
        "Add one (see package.json.example) or say in the PR that no checks ran.",
    }));
    process.exit(0);
  }

  const failures = [];
  for (const script of ["qa"]) {
    try {
      execSync(`npm run ${script}`, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      const out = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim().split("\n").slice(-25).join("\n");
      failures.push(`npm run ${script} FAILED:\n${out}`);
    }
  }

  if (failures.length === 0) allow();

  deny(
    `Push blocked. ${failures.length} check(s) failed:\n\n` +
    failures.map((f, i) => `${i + 1}. ${f}`).join("\n\n") +
    `\n\nFix these, then push again. To push anyway (say so to the user first): ` +
    `prefix the command with SKIP_QA=1.`
  );
}
