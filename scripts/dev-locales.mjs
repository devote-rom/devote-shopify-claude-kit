// Send this repo's locales/*.json to a development theme, the one `shopify theme dev` made.
//
// Exists because theme dev never uploads locales (.shopifyignore lists locales/*.json so no push
// carries them), so a dev theme showed "Translation missing" for every key a build added, and there
// was no gated way to send them: --only "locales/*.json" sends nothing (the ignore file wins) and a
// --path push is refused by the ship gate (1 Dec 2026).
//
//   npm run dev:locales -- --theme <dev theme id>
//
// Asks Shopify for the theme's role and refuses unless it is "development". Pushes only
// locales/*.json, from a temporary folder, with --nodelete. Templates, sections and settings JSON
// never go: those still travel only through npm run deploy.
//
// Records what it sent in .editor-baseline.json, when that theme already has a baseline there, as
// deploy does after pushing locales. Without it, the next deploy to that theme took the sent copies
// for editor changes and wrote them over locale edits made since (Dec 2026).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deployTarget, ROOT } from "./approval.mjs";
import { execCli, isMain, oneFlag, slashKeys } from "./platform.mjs";
import { pushResult, themeList } from "./shopify-json.mjs";
import { hashFile } from "./theme-sync.mjs";

const NOTHING = "Nothing was pushed.";

/** Every locales/*.json in the repo (top level only, as .shopifyignore's glob), as repo paths. */
export function localeFiles(root) {
  const dir = join(root, "locales");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json") && statSync(join(dir, f)).isFile()).sort().map((f) => `locales/${f}`);
}

/**
 * Sets theme's entries in root's .editor-baseline.json to the hashes (16 characters, as editor
 * baselines hold) of the files just sent, read from from. A theme with no baseline gets none: deploy
 * then treats every difference as unknown and leaves the repo's files as they are.
 * @returns {boolean} whether a baseline was updated
 */
export function recordSent(root, theme, files, from = root) {
  const file = join(root, ".editor-baseline.json");
  if (!existsSync(file)) return false;
  const all = JSON.parse(readFileSync(file, "utf8"));
  if (!all[theme]) return false;
  all[theme] = { ...slashKeys(all[theme]), ...Object.fromEntries(files.map((f) => [f, hashFile(join(from, f), 16)])) };
  writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
  return true;
}

/**
 * Whether theme list output says this theme is a development theme.
 * @returns {{ ok: boolean, why: string }}
 */
export function devThemeVerdict(listOutput, theme, store = "the store") {
  const themes = themeList(listOutput);
  if (!themes) return { ok: false, why: "Could not read Shopify's theme list, so the theme's role is not known." };
  const t = themes.find((x) => x.id === String(theme));
  if (!t) return { ok: false, why: `There is no theme ${theme} on ${store}.` };
  const role = String(t.role ?? "").toLowerCase();
  if (role !== "development") {
    return { ok: false, why: `Theme ${theme}${t.name ? ` (${t.name})` : ""} is ${role ? `a ${role} theme` : "a theme with no role"}, not a development theme. dev:locales only sends to a theme shopify theme dev made; a preview theme gets its locales from npm run deploy.` };
  }
  return { ok: true, why: "" };
}

/** Runs the command; returns the exit code. exec and log are injectable for the tests. */
export function devLocales({ argv = process.argv, root = ROOT, exec = execCli, log = console.log } = {}) {
  let theme, storeFlag;
  try { theme = oneFlag("--theme", argv); storeFlag = oneFlag("--store", argv); } catch (e) { log(`${e.message} ${NOTHING}`); return 1; }
  if (!theme || !/^\d+$/.test(theme)) { log(`Say which development theme: npm run dev:locales -- --theme <id> (shopify theme dev prints it). ${NOTHING}`); return 1; }
  const store = storeFlag || deployTarget({ root }).store;
  if (!store) { log(`No store: package.json's deploy script has no --store, and none was given with --store. ${NOTHING}`); return 1; }

  let list;
  try {
    list = exec("shopify", ["theme", "list", "--store", store, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
  } catch (e) {
    log(`Could not ask Shopify which themes ${store} has (${String(e.message).split("\n")[0]}), so theme ${theme} could not be confirmed as a development theme. ${NOTHING}`);
    return 1;
  }
  const verdict = devThemeVerdict(list, theme, store);
  if (!verdict.ok) { log(`${verdict.why} ${NOTHING}`); return 1; }

  const files = localeFiles(root);
  if (!files.length) { log(`This repo has no locales/*.json. ${NOTHING}`); return 1; }

  let stage;
  try {
    stage = mkdtempSync(join(tmpdir(), "dev-locales-"));
    mkdirSync(join(stage, "locales"));
    for (const f of files) cpSync(join(root, f), join(stage, f));
  } catch (e) {
    log(`Could not copy the locale files to a temporary folder (${String(e.message).split("\n")[0]}). ${NOTHING}`);
    if (stage) rmSync(stage, { recursive: true, force: true });
    return 1;
  }
  try {
    let out;
    try {
      out = exec("shopify", ["theme", "push", "--store", store, "--theme", theme, "--nodelete", "--path", stage, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    } catch (e) {
      log(`The push failed (${String(e.message).split("\n")[0]}). Check the dev theme before relying on its text.`);
      return 1;
    }
    const result = pushResult(out, stage);
    if (!result) { log("Could not read the push result, so it is not known what uploaded."); return 1; }
    if (result.skipped) { log(`Shopify pushed nothing (${result.skipped}).`); return 1; }
    const rejected = Object.entries(result.errors);
    if (rejected.length) {
      log("Shopify rejected these files; the dev theme still has its old copies:");
      for (const [f, msgs] of rejected) log(`  ${f}: ${[].concat(msgs).join("; ")}`);
      return 1;
    }
    log(`Sent to development theme ${theme} on ${store}:\n  ${files.join("\n  ")}`);
    try {
      if (recordSent(root, theme, files, stage)) log(`Recorded in .editor-baseline.json, so the next deploy to theme ${theme} knows the theme holds these.`);
    } catch (e) {
      log(`Could not record them in .editor-baseline.json (${String(e.message).split("\n")[0]}). A deploy to theme ${theme} will stop on them as changed on the theme; it never writes over yours.`);
      return 1;
    }
    return 0;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) process.exit(devLocales());
