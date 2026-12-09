// Live Sync: bring the live theme into the repo, templates and settings included.
//
// Exists because `shopify theme pull --live --path .` obeys .shopifyignore, which lists templates/*.json,
// sections/*.json, config/settings_data.json and locales/*.json so no push carries them. A hotfix branch
// kept week-old templates, and its first deploy to a fresh duplicate of live stopped on every one of
// them (Nov 2026). A pull into an empty folder has no ignore file, so this pulls there and copies in.
//
//   npm run live-sync        # reads live, writes only in this repo, never pushes
//
// Refuses while the theme folders have uncommitted changes. A file live no longer has is listed, never
// deleted, and a file git ignores is never written over, because git could not bring it back.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execCli, isMain, oneFlagOrStop, slashes } from "./platform.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const THEME_DIRS = ["assets", "blocks", "config", "layout", "locales", "sections", "snippets", "templates"];

/** Every theme file under a folder, as repo paths with forward slashes. */
export function themeFiles(root) {
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  return THEME_DIRS.filter((d) => existsSync(join(root, d))).flatMap((d) => walk(join(root, d))).map((f) => slashes(relative(root, f))).sort();
}

/** What the live copy changes: new files, files it replaces, ignored files left alone, and files live lacks. */
export function syncPlan(live, repo, same, ignored = []) {
  const has = new Set(repo), onLive = new Set(live), ign = new Set(ignored);
  const differ = live.filter((f) => has.has(f) && !same(f));
  return {
    added: live.filter((f) => !has.has(f)),
    replaced: differ.filter((f) => !ign.has(f)),
    left: differ.filter((f) => ign.has(f)),
    notOnLive: repo.filter((f) => !onLive.has(f)),
  };
}

function main() {
  const store = oneFlagOrStop("--store") || process.env.SHOPIFY_STORE;
  if (!store) { console.log("Say which store: npm run live-sync -- --store x.myshopify.com, or SHOPIFY_STORE. Nothing changed."); process.exit(1); }
  const dirs = THEME_DIRS.filter((d) => existsSync(join(ROOT, d)));
  let dirty, ignored;
  const git = (...a) => execFileSync("git", ["-c", "core.quotePath=false", ...a, "--", ...dirs], { cwd: ROOT, encoding: "utf8" }).trim();
  try {
    dirty = git("status", "--porcelain");
    ignored = git("ls-files", "--others", "--ignored", "--exclude-standard").split("\n").filter(Boolean);
  }
  catch { console.log("Could not ask git whether the theme folders have uncommitted changes, so nothing was synced."); process.exit(1); }
  if (dirty) { console.log(`The theme folders have uncommitted changes. Commit or stash them, then sync:\n${dirty}`); process.exit(1); }
  const dir = mkdtempSync(join(tmpdir(), "live-sync-"));
  try {
    execCli("shopify", ["theme", "pull", "--store", store, "--live", "--path", dir], { stdio: ["ignore", "ignore", "inherit"] });
    const live = themeFiles(dir);
    if (!live.includes("layout/theme.liquid")) { console.log("The pull from live brought no layout/theme.liquid, so it is not the whole theme. Nothing changed."); process.exit(1); }
    const text = (f) => readFileSync(f).toString("latin1").replace(/\r\n/g, "\n");
    const { added, replaced, left, notOnLive } = syncPlan(live, themeFiles(ROOT), (f) => text(join(dir, f)) === text(join(ROOT, f)), ignored);
    const take = [...added, ...replaced];
    for (const f of take) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); cpSync(join(dir, f), join(ROOT, f)); }
    if (!take.length && !left.length) console.log("The repo already matches live.");
    if (added.length) console.log(`New from live:\n  ${added.join("\n  ")}`);
    if (replaced.length) console.log(`Replaced by live's version (committed work live does not have yet is undone in these, so check each one in git diff):\n  ${replaced.join("\n  ")}`);
    if (left.length) console.log(`Different on live, but git ignores them here, so they were left as they are:\n  ${left.join("\n  ")}`);
    if (notOnLive.length) console.log(`In the repo, not on live (left as they are):\n  ${notOnLive.join("\n  ")}`);
    if (take.length) console.log("\nNothing was pushed. Review with git diff, then commit it as the Live Sync.");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (isMain(import.meta.url)) main();
