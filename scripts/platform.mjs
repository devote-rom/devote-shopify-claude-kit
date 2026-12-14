// What differs on Windows, in one place, so every script starts commands the same way.
//
// Exists because a developer on Windows (Nov 2026) could not deploy or run QA: the scripts started
// the Shopify CLI with execFileSync("shopify", ...), and on Windows the CLI is shopify.cmd, which
// Node does not start without a shell (ENOENT, or EINVAL since Node 20). Deploy stopped at "Could
// not read which theme is live" and QA said the CLI was not installed when it was. The same went
// for npx and npm, for `sleep`, for `/usr/bin/env which`, and for the check that a script was run
// directly (process.argv[1] against the module's path), which differs in slashes and drive-letter
// form there, so kit-version.mjs printed nothing and install.sh wrote an empty .devote-kit-version.
import { execFileSync, execSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

// The full path of a command on PATH, or null. On Windows only the PATHEXT forms count: the npm
// global folder also holds an extension-less shell script of the same name, which Node cannot run.
export function which(cmd, { env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const win = platform === "win32";
  const path = env.PATH ?? env.Path ?? "";
  const exts = win ? (/\.[a-z0-9]+$/i.test(cmd) ? [""] : (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)) : [""];
  for (const dir of path.split(win ? ";" : ":").filter(Boolean)) {
    for (const ext of exts) {
      const full = join(dir, cmd + ext);
      if (exists(full)) return full;
    }
  }
  return null;
}

// Where each command's own Node entry point sits, relative to its .cmd shim (npm's global folder) or
// to node.exe (npm and npx ship inside Node's own folder on Windows).
const ENTRY = {
  shopify: (shim, opts) => [shim && join(dirname(shim), "node_modules", "@shopify", "cli", "bin", "run.js"),
    opts.env.APPDATA && join(opts.env.APPDATA, "npm", "node_modules", "@shopify", "cli", "bin", "run.js")],
  npm: () => [join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js")],
  npx: () => [join(dirname(process.execPath), "node_modules", "npm", "bin", "npx-cli.js")],
};

// How to start a command: { file, args } for execFileSync, or { shell } for execSync when Windows
// has only a .cmd shim and no entry point could be found.
export function command(cmd, args, { env = process.env, platform = process.platform, exists = existsSync } = {}) {
  if (platform !== "win32" || !ENTRY[cmd]) return { file: cmd, args };
  const opts = { env, platform, exists };
  const shim = which(cmd, opts);
  const entry = ENTRY[cmd](shim, opts).find((p) => p && exists(p));
  if (entry) return { file: process.execPath, args: [entry, ...args] };
  // Last resort: through cmd.exe, each argument quoted. Plain double quotes keep & | < > ^ literal.
  const q = (a) => (/^[\w@%+=:,./\\-]+$/.test(a) ? a : `"${String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);
  return { shell: [shim ? `"${shim}"` : cmd, ...args.map(q)].join(" ") };
}

// execFileSync for the commands that are .cmd shims on Windows (shopify, npm, npx); anything else
// passes straight through.
export function execCli(cmd, args = [], opts = {}) {
  const c = command(cmd, args);
  return c.shell ? execSync(c.shell, opts) : execFileSync(c.file, c.args, opts);
}

export const haveCli = (cmd) => Boolean(which(cmd));

// A pause without a `sleep` binary (Windows has none).
export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// A Git Bash drive path (/d/x, /D/x, /c) as Windows reads it (D:/x, C:/); any other path, and every
// path off Windows, as it is: on a Mac /d/x is a folder called d. Every hook and script that takes a
// folder from a command (cd, --path, git -C) reads it through this. 8 Dec 2026: the no-kit hook
// resolved `cd "/d/<brand>"` to D:\d\<brand>, a folder that does not exist, and denied the push.
export function gitBashPath(path, platform = process.platform) {
  if (platform !== "win32") return path;
  return path.replace(/^\/([A-Za-z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`);
}

// Was this module run directly (node scripts/x.mjs), not imported? Compared as real paths, and on
// Windows without case and with Git Bash's /d/ form read as D:/.
export function isMain(metaUrl, argv1 = process.argv[1], platform = process.platform) {
  if (!argv1) return false;
  const win = platform === "win32";
  const norm = (p) => {
    p = gitBashPath(p, platform);
    let r;
    try { r = realpathSync(p); } catch { r = resolve(p); }
    return win ? r.replace(/\\/g, "/").toLowerCase() : r;
  };
  return norm(argv1) === norm(fileURLToPath(metaUrl));
}

// A path in a theme or repo as every baseline and stamp keys it: relative to the root, with forward
// slashes. Exists because on Windows (Nov 2026) relative() gave "assets\x.woff", so a baseline
// written by a Windows deploy matched nothing on a Mac and the other way round, and theme check's
// "d:\..." paths never started with ROOT's "D:\...", so its baseline kept absolute paths. The
// win32 relative() compares drive letters and folders without case.
/**
 * A command-line flag's value. The last copy wins: `npm run deploy -- --theme X` adds a second
 * --theme after the one package.json's script already passes, and the person typing means theirs.
 * 20 Nov 2026: the first copy won, and a release meant for one theme was deployed to another.
 */
export function flag(name, argv = process.argv) {
  const i = argv.lastIndexOf(name);
  return i > -1 && i + 1 < argv.length ? argv[i + 1] : null;
}
/** Every different value a flag was given, so a script can say which one it used. */
export const flagValues = (name, argv = process.argv) => [...new Set(argv.flatMap((a, i) => (a === name && i + 1 < argv.length ? [argv[i + 1]] : [])))];
/**
 * A flag that may name several things, from every copy, each split on commas: `--json a --json b,c`
 * is a, b and c. 9 Dec 2026: deploy read only the last --json, pushed one template of three and
 * still said it was done.
 */
export const flagList = (name, argv = process.argv) => [...new Set(flagValues(name, argv).flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean))];
/** A flag that names one thing. Two different values throw, rather than one being used quietly. */
export function oneFlag(name, argv = process.argv) {
  const all = flagValues(name, argv);
  if (all.length > 1) throw new Error(`${name} was given ${all.length} times (${all.join(", ")}), but it takes one value. Give it once.`);
  return all[0] ?? null;
}
/** oneFlag for a command: a repeat prints why and exits 1 before anything is done. */
export function oneFlagOrStop(name, argv = process.argv) {
  try { return oneFlag(name, argv); } catch (e) { console.log(`${e.message} Stopping.`); process.exit(1); }
}

export const slashes = (p) => String(p).replace(/\\/g, "/");
export function repoPath(root, p, platform = process.platform) {
  const api = platform === "win32" ? win32 : posix;
  return slashes(api.isAbsolute(p) ? api.relative(root, p) : p);
}
// A baseline read from disk with its file keys in that form, so one written before this fix (or on
// the other platform) still matches.
export const slashKeys = (o) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [slashes(k), v])) : o);
