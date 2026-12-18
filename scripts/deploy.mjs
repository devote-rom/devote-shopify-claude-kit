// The only way to push this theme. It never overwrites work someone did in the theme editor.
//
// Exists because on 30 Sep 2026 Marcel changed a client's homepage video, image and copy in the editor
// while code kept being pushed; one more push of templates/index.json would have wiped it.
// People edit a live Shopify theme in the editor, and a repo push does not know.
//
//   npm run deploy                   # QA, push code, then carry-over, forms, SEO, accessibility, widths, browsers, visual,
//                                    # live comparison, journeys and speed on the preview
//   npm run deploy -- --skip-walks   # while iterating: no SEO or speed, and it says so (not for handover)
//   npm run deploy -- --recheck-all  # every page walk on every page: ignores design/check-ledger.json, which
//                                    # otherwise skips pages unchanged since they passed (scripts/check-ledger.mjs)
//   npm run deploy -- --small --page /products/x   # fast lane for a small change: checks that one page
//                                    # only, and the QA pass says what did not run (scripts/small-change.mjs)
//   npm run deploy -- --scoped       # middle lane: only the walks the change can affect, on the pages
//                                    # that render it; the full run when anything shared changed
//                                    # (scripts/scoped-change.mjs)
//   npm run deploy -- --with-json    # also push your template/settings changes, only if safe
//                                    # (changed locales/*.json go on every deploy, once the editor check passes)
//   npm run deploy -- --pull         # just bring editor changes and other people's code into the repo
//                                    # (never over a file of yours: with no record of the last sync,
//                                    # the theme's copy of a file you also have goes in .theme-incoming/)
//   npm run deploy -- --first-sync   # first deploy from this repo to a theme, when nobody else has pushed to it
//   npm run deploy -- --with-json --json templates/product.json,templates/collection.json
//                                    # push only these editor files of yours (parallel page builds);
//                                    # --json and --page can also be repeated, and every copy counts
// Runs one at a time: a second deploy waits for the first (lock in .deploy.lock), so two
// people or agents deploying together never interleave a pull, a baseline and a push.
//
// Editor-owned files: templates/**/*.json, config/settings_data.json, sections/*.json (the
// header and footer groups) and locales/*.json (Edit default theme content). Every deploy first pulls them from the target theme and compares
// with .editor-baseline.json, the hashes of what the theme held at the last sync:
//   - theme differs from the baseline: someone edited it. Their files are written into the
//     repo, nothing is pushed, and the run stops. Review, commit, run again. Where your copy
//     differs from the baseline too, theirs goes to .theme-incoming/ instead, never over yours.
//   - theme matches the baseline: nobody has touched it since. Code is pushed; with
//     --with-json, your changed editor files are pushed too, and the baseline moves on.
// Target: --store and --theme, or SHOPIFY_STORE and THEME_ID. Set them in package.json's deploy script.
import { execFileSync, spawnSync } from "node:child_process";
import { VISUAL_BASE, VISUAL_OUT, VISUAL_PENDING, clearQaPass, readVisualPending, writeQaPass } from "./qa-pass.mjs";
import { pathList, stateAgeDays, stateIncomplete } from "./qa/page-list.mjs";
import { THROTTLED_MESSAGE, throttled } from "./qa/pace.mjs";
import { LOGIN_ONLY_EXIT } from "./qa/login-only.mjs";
import { pushResult, themeList } from "./shopify-json.mjs";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewLink } from "./approval.mjs";
import { execCli, flag, flagList, flagValues, slashes, slashKeys, sleepSync } from "./platform.mjs";
import { checkStore } from "./dev-store.mjs";
import { ownAddress, servesShopify, unlock as unlockStorefront, walkTarget } from "./qa/preview-session.mjs";
import { codeHash, reviewStatus } from "./review-stamp.mjs";
import { CODE_GLOBS, classify, codeFilesIn, hashFile, isTempName, upgradeBaseline } from "./theme-sync.mjs";
import { lineChanges, smallNotRun, smallVerdict } from "./small-change.mjs";
import { dataErrors, editorDiffers, mappingProof, metaobjectTemplatesIn, scopeChange, scopedNotes, scopedNotRun, scopedWalks, templatesOnlyIn } from "./scoped-change.mjs";
import { readCatalogue } from "./qa/catalogue.mjs";
import { openLedger } from "./check-ledger.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const STORE = flag("--store") || process.env.SHOPIFY_STORE;
const THEME = flag("--theme") || process.env.THEME_ID;
if (!STORE || !THEME) { console.log("Say which store and theme: --store x.myshopify.com --theme <id>, or SHOPIFY_STORE and THEME_ID. Stopping."); process.exit(1); }
for (const n of ["--store", "--theme", "--domain"]) {
  const all = flagValues(n);
  if (all.length > 1) console.log(`${n} was given ${all.length} times (${all.join(", ")}). Using ${flag(n)}, the last one, which is the one typed after npm run deploy --.`);
}
const WITH_JSON = process.argv.includes("--with-json");
const PULL_ONLY = process.argv.includes("--pull");
const BASELINE = join(ROOT, ".editor-baseline.json");
const ONLY_JSON = flagList("--json").length ? flagList("--json").map(slashes) : null;
// The store's real domain: the SEO and speed walks test the preview on it, because the
// myshopify.com address adds a redirect no visitor pays (see DEVOTE-KIT.md, speed). Until the
// store launches the domain serves the old site, so the walks use the myshopify.com preview with
// the storefront password instead (scripts/qa/preview-session.mjs).
const DOMAIN = (flag("--domain") || process.env.SHOP_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
const SKIP_WALKS = process.argv.includes("--skip-walks");
const FIRST_SYNC = process.argv.includes("--first-sync");
const SMALL = process.argv.includes("--small");
const SCOPED = process.argv.includes("--scoped");
const RECHECK_ALL = process.argv.includes("--recheck-all");
if (SCOPED && (SMALL || SKIP_WALKS || PULL_ONLY || WITH_JSON)) { console.log("--scoped cannot go with --small, --skip-walks, --pull or --with-json: it picks its own pages, template and settings JSON can change any page, and it is a real check. Stopping."); process.exit(1); }
const PAGES = [...new Set(flagList("--page").flatMap((p) => pathList(p, "--page")).map((p) => (p.startsWith("/") ? p : `/${p}`)))];
for (const [n, v] of [["--json", ONLY_JSON || []], ["--page", flagList("--page")]]) {
  const f = v.find((x) => x.startsWith("--"));
  if (f) { console.log(`${n} is followed by ${f}, another flag, not a value. Give ${n} its value. Stopping.`); process.exit(1); }
}
if (SMALL) {
  if (WITH_JSON || SKIP_WALKS || PULL_ONLY) { console.log("--small cannot go with --with-json, --skip-walks or --pull: template JSON never takes the fast lane, and the fast lane is a real check. Stopping."); process.exit(1); }
  if (!PAGES.length) { console.log("--small needs the page the change shows on: npm run deploy -- --small --page /products/<handle> (up to three, comma-separated or with --page repeated). Stopping."); process.exit(1); }
  if (PAGES.length > 3) { console.log("--small checks up to three pages. More than that is not a small change: run a full npm run deploy. Stopping."); process.exit(1); }
}
const CODE_BASELINE = join(ROOT, ".theme-baseline.json");
const INCOMING = join(ROOT, ".theme-incoming");

// one deploy at a time
const LOCK = join(ROOT, ".deploy.lock");
for (let waited = 0; ; waited += 2) {
  try { mkdirSync(LOCK); break; } catch {
    if (waited === 0) console.log("Another deploy is running. Waiting for it to finish...");
    if (waited > 900) { console.log(`Still locked after 15 minutes. If no deploy is running, remove ${LOCK}.`); process.exit(1); }
    sleepSync(2000);
  }
}
const unlock = () => { try { rmSync(LOCK, { recursive: true, force: true }); } catch {} };
process.on("exit", unlock);
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));
// locales too: the theme editor's "Edit default theme content" writes locales/*.json
const METAOBJECT_GLOB = "templates/metaobject/*.json";
const EDITOR_GLOBS = ["templates/*.json", "templates/customers/*.json", "config/settings_data.json", "sections/*.json", "locales/*.json"];

const run = (args, opts = {}) => execCli("shopify", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...opts });
// A push "with errors" still exits 0 and prints success, while Shopify has silently kept the old
// copy of every rejected file (1 Oct 2026: an invalid header schema never uploaded and the
// deploy said "Code pushed"). Push with --json and stop on any rejected file.
function pushChecked(args, opts = {}) {
  const out = run([...args, "--json"], { ...opts, stdio: ["ignore", "pipe", "inherit"] });
  const at = args.indexOf("--path");
  const result = pushResult(out, at >= 0 ? args[at + 1] : opts.cwd);
  if (!result) { console.log("Could not read the push result, so it is not known what uploaded. Stopping."); process.exit(1); }
  if (result.skipped) { console.log(`Shopify pushed nothing (${result.skipped}). Stopping.`); process.exit(1); }
  const errors = result.errors;
  if (Object.keys(errors).length) {
    console.log("Shopify rejected these files; the theme still has the old copies:");
    for (const [f, msgs] of Object.entries(errors)) console.log(`  ${f}: ${[].concat(msgs).join("; ")}`);
    process.exit(1);
  }
}
// Editor files, line endings read as LF (scripts/theme-sync.mjs), 16 characters as baselines have always held.
const hash = (f) => hashFile(f, 16);
// { theme: { file: hash } }, with every file key in forward slashes: a baseline a Windows deploy wrote
// before 1.6.3 had "assets\x.woff" keys that matched nothing on a Mac. Rewritten that way on the next save.
const readBaselines = (f) => Object.fromEntries(Object.entries(existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {}).map(([t, m]) => [t, slashKeys(m)]));
function list(dir) {
  const out = [];
  for (const sub of ["templates", "templates/customers", "config", "sections", "locales"]) {
    const d = join(dir, sub);
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (!statSync(p).isFile() || !f.endsWith(".json")) continue;
      if (sub === "config" && f !== "settings_data.json") continue;
      out.push(slashes(relative(dir, p)));
    }
  }
  return out.sort();
}

// Never the live theme, unless Shopify says this is a development store (DEVOTE-KIT.md, "Never,
// on any store"). Before this, a live theme id in package.json would have been pushed to like any
// preview. Could not check means stop: an unknown theme is not a preview.
let liveIds;
try {
  const themes = themeList(run(["theme", "list", "--store", STORE, "--role", "live", "--json"]));
  if (!themes) throw new Error("the Shopify CLI printed a theme list this kit cannot read");
  liveIds = themes.map((t) => t.id);
}
catch (e) { console.log(`Could not read which theme is live on ${STORE}, so this might be it. Stopping. (${String(e.message).split("\n")[0]})`); process.exit(1); }
if (!liveIds.length) { console.log(`Shopify listed no live theme on ${STORE}, so it is not known whether ${THEME} is live. Stopping.`); process.exit(1); }
const TARGET_IS_LIVE = liveIds.includes(String(THEME));
if (TARGET_IS_LIVE) {
  const dev = checkStore(STORE);
  if (dev.error) { console.log(`Theme ${THEME} is the live theme, and it could not be confirmed that ${STORE} is a development store (${dev.error}). Stopping.`); process.exit(1); }
  if (!dev.dev) { console.log(`Theme ${THEME} is the live theme on ${STORE}, a real store (Shopify type: ${dev.type ?? "none"}). Deploy to an unpublished preview theme instead. Stopping.`); process.exit(1); }
  console.log(`Theme ${THEME} is the live theme. Allowed: ${STORE} is a development store.`);
}
// No domain means no SEO, accessibility or speed checks. Stop before pushing rather than after,
// so nothing goes up unchecked (--skip-walks says so on purpose).
if (!DOMAIN && !SKIP_WALKS && !PULL_ONLY) {
  console.log("Not deploying: no --domain in package.json's deploy script (the store's real domain, e.g. www.acme.com.au), so the SEO, accessibility and speed checks cannot run. Add it and deploy again.");
  process.exit(1);
}

// 0. Code someone else pushed (scripts/theme-sync.mjs). Checked before anything else, so a deploy
// never puts back an old copy of a file another person changed on the theme.
if (existsSync(INCOMING) && readdirSync(INCOMING, { recursive: true }).length) {
  console.log("Not deploying: .theme-incoming/ still holds the theme's versions of files that differ from yours.");
  console.log("Merge what you want to keep into the matching file in the repo, delete .theme-incoming/, then deploy again.");
  process.exit(1);
}
const codeRemoteDir = mkdtempSync(join(tmpdir(), "code-pull-"));
run(["theme", "pull", "--store", STORE, "--theme", THEME, "--path", codeRemoteDir, ...CODE_GLOBS.flatMap((g) => ["--only", g])]);
const remoteCode = Object.fromEntries(codeFilesIn(codeRemoteDir).map((f) => [f, hashFile(join(codeRemoteDir, f))]));
if (!Object.keys(remoteCode).length) { console.log("Pulled no code from the theme, so it is not known what others changed. Stopping."); process.exit(1); }
const localCode = Object.fromEntries(codeFilesIn(ROOT).map((f) => [f, hashFile(join(ROOT, f))]));
const allCodeBase = readBaselines(CODE_BASELINE);
// A baseline an older kit wrote holds raw-byte hashes: read each entry the way files are hashed now.
if (allCodeBase[THEME]) allCodeBase[THEME] = upgradeBaseline(allCodeBase[THEME], [codeRemoteDir, ROOT]);
const saveCodeBase = (b) => { allCodeBase[THEME] = b; writeFileSync(CODE_BASELINE, JSON.stringify(allCodeBase, null, 2) + "\n"); };
const HAD_CODE_BASE = Boolean(allCodeBase[THEME]);
const sync = classify(allCodeBase[THEME] || null, remoteCode, localCode);
// With no record of the last sync, a file that differs cannot be called theirs or yours. --pull used
// to take the theme's copy of every one, which replaced a developer's uncommitted work on a fresh
// duplicate of live that nobody else had touched (Nov 2026). Now a file the repo lacks comes in, and
// the theme's copy of a file the repo has goes to .theme-incoming/, leaving yours as it is.
if (PULL_ONLY) {
  for (const f of sync.unknown) (f in localCode ? sync.clash : sync.take).push(f);
  sync.unknown = [];
}
if (sync.unknown.length && !FIRST_SYNC) {
  console.log(`Not deploying: this is the first deploy from this repo to theme ${THEME}, and ${sync.unknown.length} code file(s) differ from what the theme holds:`);
  for (const f of sync.unknown.slice(0, 25)) console.log(`  ${f}`);
  if (sync.unknown.length > 25) console.log(`  and ${sync.unknown.length - 25} more`);
  console.log("With no record of the last sync it cannot tell your changes from someone else's.");
  console.log("If nobody else has pushed to this theme (a fresh duplicate of live), these are yours: npm run deploy -- --first-sync");
  console.log("If someone else may have: npm run deploy -- --pull. It leaves your files as they are and puts the theme's copies in .theme-incoming/ to compare.");
  process.exit(1);
}
if (sync.take.length || sync.clash.length) {
  for (const f of sync.take) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); cpSync(join(codeRemoteDir, f), join(ROOT, f)); }
  for (const f of sync.clash) { mkdirSync(dirname(join(INCOMING, f)), { recursive: true }); cpSync(join(codeRemoteDir, f), join(INCOMING, f)); }
  // No earlier record: the theme as it is now becomes the last sync, so once .theme-incoming/ is
  // merged and deleted, your differing files count as your changes and deploy pushes them.
  const base = HAD_CODE_BASE ? { ...allCodeBase[THEME] } : { ...remoteCode };
  for (const f of [...sync.take, ...sync.clash]) base[f] = remoteCode[f];
  saveCodeBase(base);
  if (sync.take.length) console.log(HAD_CODE_BASE
    ? `Someone else changed these on the theme since your last sync. Brought into the repo:\n  ${sync.take.join("\n  ")}`
    : `On the theme but not in the repo. Brought into the repo:\n  ${sync.take.join("\n  ")}`);
  if (sync.clash.length) console.log(HAD_CODE_BASE
    ? `You and someone else both changed these. Their versions are in .theme-incoming/ to merge:\n  ${sync.clash.join("\n  ")}`
    : `These differ from the theme, and with no record of the last sync it cannot tell whose change it is. Your files were left as they are; the theme's copies are in .theme-incoming/ to compare:\n  ${sync.clash.join("\n  ")}`);
  if (!PULL_ONLY || sync.clash.length) {
    console.log("\nNothing was pushed. Review with git diff" + (sync.clash.length ? ", merge .theme-incoming/ and delete it" : "") + ", commit, then deploy again.");
    process.exit(1);
  }
}
if (PULL_ONLY && !sync.take.length && !allCodeBase[THEME]) saveCodeBase(remoteCode);

// 1. What does the theme hold right now?
const remote = mkdtempSync(join(tmpdir(), "editor-pull-"));
const only = EDITOR_GLOBS.flatMap((g) => ["--only", g]);
run(["theme", "pull", "--store", STORE, "--theme", THEME, "--path", remote, ...only]);
const remoteFiles = list(remote);
if (!remoteFiles.length) { console.log("Pulled nothing from the theme, so nothing is known about the editor. Stopping."); process.exit(1); }
const remoteHashes = Object.fromEntries(remoteFiles.map((f) => [f, hash(join(remote, f))]));
const baseline = upgradeBaseline(readBaselines(BASELINE)[THEME] || null, [remote, ROOT], 16);

// With a baseline, a file the theme changed since then was edited in the editor, and comes into the
// repo only if your copy is still the baseline's: a repo file that differs from both is yours too,
// committed or not, and the theme's copy goes to .theme-incoming/ (deploy once wrote a dev theme's
// older locales over uncommitted edits to every one of them, Dec 2026). Without a baseline, only a
// file the repo lacks is safe to bring in; the theme's copy of a file the repo has goes to
// .theme-incoming/, so a first deploy or --pull never writes over your template work (the same
// overwrite as the code files above).
const localHash = (f) => (existsSync(join(ROOT, f)) ? hash(join(ROOT, f)) : null);
const changedOnTheme = remoteFiles.filter((f) => !isTempName(f) && (baseline ? remoteHashes[f] !== baseline[f] : true));
const yoursToo = (f) => { const l = localHash(f); return l !== null && l !== remoteHashes[f] && (!baseline || l !== baseline[f]); };
const editedInEditor = changedOnTheme.filter((f) => (baseline ? !yoursToo(f) : !existsSync(join(ROOT, f))));
const editorUnknown = changedOnTheme.filter(yoursToo);

function adoptRemote(files) {
  for (const f of files) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); cpSync(join(remote, f), join(ROOT, f)); }
  const all = readBaselines(BASELINE);
  all[THEME] = remoteHashes;
  writeFileSync(BASELINE, JSON.stringify(all, null, 2) + "\n");
}

if (editorUnknown.length) {
  for (const f of editorUnknown) { mkdirSync(dirname(join(INCOMING, f)), { recursive: true }); cpSync(join(remote, f), join(INCOMING, f)); }
  adoptRemote(editedInEditor);
  if (editedInEditor.length) console.log(`${baseline ? "The theme was edited in the editor since the last sync. Pulled into the repo" : "On the theme but not in the repo. Brought into the repo"}:\n  ${editedInEditor.join("\n  ")}`);
  console.log(baseline
    ? `You and the theme (the editor, someone else, or a push that did not record itself) both changed these template, settings or locale files since the last sync. Your files were left as they are; the theme's copies are in .theme-incoming/ to merge:\n  ${editorUnknown.join("\n  ")}`
    : `These template and settings files differ from the theme, and with no record of the last sync it cannot tell whose change it is. Your files were left as they are; the theme's copies are in .theme-incoming/ to compare:\n  ${editorUnknown.join("\n  ")}`);
  console.log("\nNothing was pushed. Keep what you want from .theme-incoming/, delete it, commit, then deploy again (add --with-json to push your template changes).");
  process.exit(1);
}
if (PULL_ONLY || editedInEditor.length) {
  adoptRemote(editedInEditor.length ? editedInEditor : []);
  if (editedInEditor.length) {
    console.log(`The theme was edited in the editor since the last sync. Pulled into the repo:\n  ${editedInEditor.join("\n  ")}`);
    console.log("\nNothing was pushed. Review with git diff, commit, then run deploy again.");
    process.exit(PULL_ONLY ? 0 : 1);
  }
  console.log("No editor changes since the last sync. Baseline recorded.");
  process.exit(0);
}

// 1b. The fast lane takes small changes only (scripts/small-change.mjs). Measured against live, not the
// preview: release ships everything that differs from live, so a one-line fix on top of a bigger change
// already on the preview is not small.
let PREVIOUS_PENDING = [];
// What release would ship: code that differs from live, changed locales, and template or settings files
// live does not have yet. Read the same way by the fast lane and the scoped lane.
function changesAgainstLive(lane) {
  const liveDir = mkdtempSync(join(tmpdir(), `${lane}-live-`));
  run(["theme", "pull", "--store", STORE, "--theme", String(liveIds[0]), "--path", liveDir, ...[...CODE_GLOBS, ...EDITOR_GLOBS, ...(lane === "scoped" ? [METAOBJECT_GLOB] : [])].flatMap((g) => ["--only", g])]);
  const liveCode = Object.fromEntries(codeFilesIn(liveDir).map((f) => [f, hashFile(join(liveDir, f))]));
  if (!Object.keys(liveCode).length) { console.log("Pulled no code from the live theme, so it is not known what this change touches. Run a full npm run deploy."); process.exit(1); }
  const changes = Object.keys(localCode).filter((f) => liveCode[f] !== localCode[f]).map((f) => (
    f in liveCode ? { path: f, ...lineChanges(join(liveDir, f), join(ROOT, f)) } : { path: f, isNew: true }
  ));
  for (const f of list(ROOT).filter((f) => f.startsWith("locales/") && (!existsSync(join(liveDir, f)) || hash(join(liveDir, f)) !== hash(join(ROOT, f))))) changes.push({ path: f });
  for (const f of list(ROOT).filter((f) => !f.startsWith("locales/") && !existsSync(join(liveDir, f)))) changes.push({ path: f, isNew: true });
  return { changes, liveDir };
}
if (SMALL) {
  const { changes } = changesAgainstLive("small");
  const small = smallVerdict(changes);
  if (!small.ok) { console.log(`Not a small change: ${small.why}. Run a full npm run deploy.`); process.exit(1); }
  console.log(`Fast lane: ${changes.map((c) => c.path).join(", ")}. Only ${PAGES.join(", ")} will be checked.`);
}
// 1c. The scoped lane (scripts/scoped-change.mjs): the pages that render the change and the walks it
// can affect. Anything shared, or a file no page can be found for, takes the full run and says why.
let SCOPE = null;
if (SCOPED) {
  const { changes, liveDir } = changesAgainstLive("scoped");
  const bad = dataErrors(ROOT, changes);
  if (bad.length) { console.log(`Not deploying: these data files do not parse, and the script that fetches them would fail:\n  ${bad.join("\n  ")}`); process.exit(1); }
  const unpushed = changes.map((c) => c.path).filter((f) => /^(templates\/.+|sections\/[^/]+)\.json$/.test(f) && (!existsSync(join(remote, f)) || hash(join(remote, f)) !== hash(join(ROOT, f))));
  if (unpushed.length) {
    for (const f of unpushed) console.log(`Not deploying: ${f} ${existsSync(join(remote, f)) ? "on the preview is not the repo's copy" : "is not on the preview"}, and --scoped never pushes template JSON, so the walks would not test it.`);
    console.log(`Deploy it with a full run: npm run deploy -- --with-json --json ${unpushed.join(",")}`);
    process.exit(1);
  }
  // Template, settings and section group JSON live already has, in the repo or on the preview: the
  // editor's work, which can change any page, so it never rides along on a few pages' walks.
  // Metaobject templates are editor-owned too, but outside list() (which also decides what --with-json
  // pushes), so the scoped lane pulls the preview's copies itself.
  const previewMeta = mkdtempSync(join(tmpdir(), "scoped-meta-"));
  let metaMiss = null;
  try { run(["theme", "pull", "--store", STORE, "--theme", THEME, "--path", previewMeta, "--only", METAOBJECT_GLOB]); }
  catch (e) { metaMiss = String(e.message).split("\n")[0]; }
  const editorFiles = [...list(ROOT), ...remoteFiles, ...[ROOT, previewMeta, liveDir].flatMap(metaobjectTemplatesIn)].filter((f) => !f.startsWith("locales/"));
  let plan = scopeChange({ root: ROOT, changes, editorDiff: editorDiffers(liveDir, [ROOT, remote, previewMeta], editorFiles), elsewhere: templatesOnlyIn(ROOT, [liveDir, remote, codeRemoteDir, previewMeta]) });
  if (!plan.full && metaMiss) plan = { full: true, why: `the preview's metaobject templates could not be pulled to compare with live (${metaMiss})` };
  // A page named in design/template-pages.json counts only once the Admin API says it uses that template.
  if (!plan.full && plan.mapped.length) {
    let cat = await readCatalogue({ store: STORE });
    if (cat.ok && cat.from === "admin" && !cat.templates) cat = await readCatalogue({ store: STORE, fresh: true });
    const unproven = mappingProof(plan.mapped, cat, STORE);
    if (unproven) plan = { full: true, why: unproven };
  }
  if (plan.full) console.log(`Scoped lane: full run instead, because ${plan.why}.`);
  else {
    SCOPE = plan;
    console.log(`Scoped lane: ${changes.map((c) => c.path).join(", ")}.`);
    if (plan.templates.length) console.log(`Templates: ${plan.templates.join(", ")}. Pages: ${plan.pages.all.join(", ")}.`);
    for (const n of scopedNotes(plan)) console.log(`${n[0].toUpperCase()}${n.slice(1)}.`);
  }
}
const LANE_PAGES = SMALL || SCOPE;

// 2. Code only ships after /code-review and /security-review have seen it (scripts/review-stamp.mjs).
const review = reviewStatus();
if (!review.ok) {
  console.log(`Not deploying: ${review.why}.`);
  console.log("Run npm run review:base, then /code-review and /security-review on the changes, fix what they find, save both reports under reviews/, then:");
  console.log("  npm run review:stamp -- --code reviews/<report>.md --security reviews/<report>.md");
  process.exit(1);
}

// 2b. QA before anything leaves this machine. Brand repos are rarely pushed to git, so the
// pre-push hook alone meant QA never ran before a deploy (Marcel, 1 Oct 2026: "before it
// deploys, run the SEO check, the speed check, the reviews and the QA checks").
if (process.env.SKIP_QA === "1") {
  console.log("QA SKIPPED (SKIP_QA=1): deploying unchecked code. Say so in the handover.");
} else {
  for (const [label, cmd, args] of [["QA guards", process.execPath, [join(ROOT, "scripts/qa/run-all.mjs")]], ["tests", process.execPath, ["--test", ...readdirSync(join(ROOT, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => join(ROOT, "tests", f))]]]) {
    try { execFileSync(cmd, args, { cwd: ROOT, stdio: "inherit" }); }
    catch { console.log(`\nNot deploying: ${label} failed. Fix them, then run deploy again. Then reflect (DEVOTE-KIT.md, "Reflect after every deploy").`); process.exit(1); }
  }
}

// 3. Theme matches the baseline: push code. The push names every editor glob with --ignore itself,
// so editor files stay out whether or not the repo has a .shopifyignore, or one that lists them.
// A brand may park .shopifyignore (one did: it hides templates from Live Sync pulls and
// theme share), and deploy then died with ENOENT before pushing anything (Rom, 30 Nov 2026).
// The theme is about to change, so any earlier QA pass no longer describes it (scripts/qa-pass.mjs).
clearQaPass();
const PUSHED_HASH = codeHash();
pushChecked(["theme", "push", "--store", STORE, "--theme", THEME, "--nodelete", ...EDITOR_GLOBS.flatMap((g) => ["--ignore", g])], { cwd: ROOT });
console.log("Code pushed. Editor-owned files were not sent.");
// Every deploy ends with the link a person opens to check the work (Marcel, 21 Oct 2026: "anytime
// you've done work on staging, you provide a link for the person to review it"). Printed on every
// exit from here on, so a failed walk still says where to look.
// A store that has not launched: its real domain still serves the old site, which ignores
// preview_theme_id, so a walk there measures the old site (one build reported a whole round of
// results that way). Asked here, so the review link and every walk use the address that shows
// this theme. Could not check means carry on as before, and say so.
let ON_SHOPIFY = null;
// --domain is the store's own myshopify.com address while it has no custom domain: behind the
// storefront password it takes the same password route as a store whose domain is not on Shopify yet.
const OWN_ADDRESS = DOMAIN.toLowerCase() === STORE.toLowerCase();
let MOVED_TO = null;
if (DOMAIN && !SKIP_WALKS && OWN_ADDRESS) {
  const own = await ownAddress(STORE);
  if (own === null) console.log(`Could not check whether ${STORE} is behind its storefront password; the walks run on it as usual.`);
  ON_SHOPIFY = own ? !own.shut : null;
  MOVED_TO = own?.movedTo || null;
} else if (DOMAIN && !SKIP_WALKS) {
  ON_SHOPIFY = await servesShopify(DOMAIN);
  if (ON_SHOPIFY === null) console.log(`Could not check whether ${DOMAIN} is on Shopify yet; the walks run on it as usual.`);
}
const PRELAUNCH_WHY = OWN_ADDRESS ? `${STORE} has no custom domain yet and is behind its storefront password` : `${DOMAIN} is not on Shopify yet (it still serves the old site)`;
const PRELAUNCH = ON_SHOPIFY === false;
const REVIEW = reviewLink({ store: STORE, theme: THEME, domain: PRELAUNCH ? null : DOMAIN });
process.on("exit", () => {
  console.log(`\nReview link: ${REVIEW}`);
  console.log("Give this link in the report, pointed at the page the work changed (put its path before ?preview_theme_id).");
  if (!TARGET_IS_LIVE) console.log('Once a person has checked it, they run npm run approve -- --by "Their name" in their own terminal; then npm run release.');
});
// The theme now holds this repo's code: that is the new last sync.
saveCodeBase({ ...remoteCode, ...localCode });

// 4. Your own editor-file changes, now that the theme is known to be untouched since the last sync.
// Changed locale files always go: they hold the text keys the code just pushed prints, and without
// them the preview showed "Translation missing" until someone pushed them by hand (Rom, 25 Nov 2026).
// Templates and settings go only with --with-json.
{
  const mine = list(ROOT).filter((f) => remoteHashes[f] !== hash(join(ROOT, f)) && (f.startsWith("locales/") || (WITH_JSON && (!ONLY_JSON || ONLY_JSON.includes(f)))));
  if (!mine.length) { if (WITH_JSON) console.log("No template or settings changes of yours to push."); }
  else {
    const stage = mkdtempSync(join(tmpdir(), "editor-push-"));
    for (const f of mine) { mkdirSync(dirname(join(stage, f)), { recursive: true }); cpSync(join(ROOT, f), join(stage, f)); }
    pushChecked(["theme", "push", "--store", STORE, "--theme", THEME, "--nodelete", "--path", stage]);
    const all = readBaselines(BASELINE);
    all[THEME] = { ...remoteHashes, ...Object.fromEntries(mine.map((f) => [f, hash(join(ROOT, f))])) };
    writeFileSync(BASELINE, JSON.stringify(all, null, 2) + "\n");
    console.log(`Pushed your changes to:\n  ${mine.join("\n  ")}\nBaseline updated. Commit .editor-baseline.json.`);
  }
}

// 5. SEO, accessibility and speed on the theme just pushed. They need the pushed theme, so they run after the
// push; the theme is an unpublished preview (or a development store's live theme), so no customer has seen it. A FAIL here
// means the preview is not ready to hand over, and the exit code says so.
if (SKIP_WALKS) {
  console.log("\nCarry-over, forms, SEO, accessibility, widths, Safari, Firefox and phones, visual, live comparison, journeys and speed NOT CHECKED (--skip-walks). Run a full npm run deploy before any handover.");
  process.exit(0);
}
if (!DOMAIN) {
  console.log("\nSEO, accessibility, widths, visual and speed NOT CHECKED: no --domain in package.json's deploy script (the store's real domain, e.g. www.acme.com.au). Add it and deploy again.");
  process.exit(1);
}
if (MOVED_TO) {
  console.log(`\nNOT CHECKED: ${STORE} now redirects to ${MOVED_TO}, so the store has a custom domain. Set --domain ${MOVED_TO} in package.json's deploy script and deploy again.`);
  process.exit(1);
}
let PASSWORD = process.env.STOREFRONT_PASSWORD || "";
const PW_FILE = join(ROOT, ".storefront-password");
if (PRELAUNCH && !PASSWORD && existsSync(PW_FILE)) PASSWORD = readFileSync(PW_FILE, "utf8").trim();
const target = walkTarget({ domain: DOMAIN, store: STORE, theme: THEME, servesShopify: ON_SHOPIFY, password: PASSWORD });
if (target.needsPassword) {
  console.log(`\nNOT CHECKED: ${PRELAUNCH_WHY}, so the walks cannot open the preview without the password. Put the storefront password in .storefront-password (gitignored) or STOREFRONT_PASSWORD and deploy again.`);
  process.exit(1);
}
const PREVIEW_URL = target.previewUrl;
const walkEnv = {};
if (PRELAUNCH) {
  try { walkEnv.PREVIEW_COOKIE = await unlockStorefront(`https://${STORE}`, PASSWORD); }
  catch (e) { console.log(`\nNOT CHECKED: ${e.message} by ${STORE}, so the walks cannot open the preview. Fix .storefront-password or STOREFRONT_PASSWORD and deploy again.`); process.exit(1); }
  walkEnv.PRELAUNCH = "1";
  console.log(`\nThe walks run on the myshopify.com preview with the storefront password, because ${PRELAUNCH_WHY}.`);
}
// The state pages (sold out, on sale, most variants, 404, cart...) the walks also open
// (scripts/qa/page-list.mjs). Found from live when missing or a month old; could not look means the
// walks run without them, and the QA pass says so.
const stateAge = stateAgeDays();
const STATES_STALE = stateAge === null || stateAge > 30 || stateIncomplete();
const notRun = SMALL ? smallNotRun(PAGES) : SCOPE ? scopedNotRun(SCOPE, { prelaunch: PRELAUNCH, statesMissing: STATES_STALE }) : PRELAUNCH ? ["live comparison", "journeys"] : [];
if (!LANE_PAGES && !PRELAUNCH && STATES_STALE) {
  console.log("\nFinding sold-out, sale and other state pages on live (design/state-pages.json)");
  const r = spawnSync(process.execPath, [join(ROOT, "scripts/qa/find-state-pages.mjs")], { cwd: ROOT, stdio: "inherit", env: { ...process.env, SHOP_DOMAIN: DOMAIN } });
  if (r.status !== 0) notRun.push("sold-out, sale and other product state pages");
}
const failedWalks = [];
// Walks that found the store open to logged-in customers only (scripts/qa/login-only.mjs): NOT
// CHECKED, never passed, and not a broken build either, or the deploy could never pass on that store.
const loginOnlyWalks = [];
const and = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] || "");
let visualToLook = 0;
const ONLY = PAGES.join(",");
// The fast and scoped lanes walk a few pages only, and the visual walk rewrites pending.json with just
// its own shots. Pictures still waiting for a person on other pages stay on the list; one the approver
// already accepted (its picture is the baseline now) drops off.
if (LANE_PAGES) {
  const accepted = (s) => existsSync(join(VISUAL_BASE, `${s}.png`)) && existsSync(join(VISUAL_OUT, `${s}.png`)) && hashFile(join(VISUAL_BASE, `${s}.png`)) === hashFile(join(VISUAL_OUT, `${s}.png`));
  PREVIOUS_PENDING = readVisualPending().filter((s) => !accepted(s));
}
const ledger = LANE_PAGES ? null : openLedger({ root: ROOT, store: STORE, theme: THEME, liveTheme: PRELAUNCH ? null : liveIds[0], recheckAll: RECHECK_ALL, codeChanged: codeHash() !== PUSHED_HASH, env: { ...process.env, ...walkEnv } });
for (const n of ledger?.notes || []) console.log(`\n${n}`);
for (const [label, script, env] of SMALL ? [
  ["visual", "scripts/qa/visual-walk.mjs", { PREVIEW_URL, VISUAL_PAGES: ONLY }],
  ["accessibility", "scripts/qa/a11y-walk.mjs", { PREVIEW_URL, A11Y_PAGES: ONLY }],
] : SCOPE ? scopedWalks(SCOPE, { previewUrl: PREVIEW_URL, liveUrl: target.liveUrl, prelaunch: PRELAUNCH, runs: process.env.RUNS || "3" }) : [
  ["carry-over", "scripts/qa/carryover-walk.mjs", { SHOPIFY_STORE: STORE, THEME_ID: THEME, SHOP_DOMAIN: DOMAIN, CARRYOVER_BASE: new URL(PREVIEW_URL).origin }],
  ["forms", "scripts/qa/forms-walk.mjs", { PREVIEW_URL, LIVE_URL: target.liveUrl }],
  ["SEO", "scripts/qa/seo-walk.mjs", { PREVIEW_URL }],
  ["accessibility", "scripts/qa/a11y-walk.mjs", { PREVIEW_URL }],
  ["widths", "scripts/qa/widths-walk.mjs", { PREVIEW_URL }],
  ["Safari, Firefox and phones", "scripts/qa/browsers-walk.mjs", { PREVIEW_URL }],
  ["visual", "scripts/qa/visual-walk.mjs", { PREVIEW_URL }],
  // Live is the reference for these two. Before launch the live address still serves the old site,
  // which is not a Shopify theme to compare with, so they are left out and the QA pass says so.
  ...(PRELAUNCH ? [] : [
    ["live comparison", "scripts/qa/live-compare-walk.mjs", { PREVIEW_URL, LIVE_URL: target.liveUrl }],
    ["journeys", "scripts/qa/journeys-walk.mjs", { PREVIEW_URL, LIVE_URL: target.liveUrl }],
  ]),
  ["speed", "scripts/qa/speed-walk.mjs", { PREVIEW_URL, LIVE_URL: target.liveUrl, RUNS: process.env.RUNS || "3" }],
]) {
  // A store limiting this computer: stop here rather than hammer it with the walks left
  if (throttled()) { failedWalks.push(`${label} (not run: ${THROTTLED_MESSAGE})`); continue; }
  const plan = ledger?.plan(script, label, env);
  if (plan?.none) { console.log(`\n${plan.lines.join("\n")}`); continue; }
  console.log(`\n${label} check on ${PREVIEW_URL}`);
  for (const l of plan?.lines || []) console.log(l);
  const r = spawnSync(process.execPath, [join(ROOT, script)], { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...walkEnv, ...env, ...plan?.env } });
  ledger?.record(plan, r.status);
  // the visual walk's 2 means pictures changed for a person to look at, not a broken build
  if (LANE_PAGES && label === "visual" && PREVIOUS_PENDING.length) {
    const shots = [...new Set([...readVisualPending(), ...PREVIOUS_PENDING])].sort();
    writeFileSync(VISUAL_PENDING, JSON.stringify({ at: new Date().toISOString(), shots }, null, 2) + "\n");
    if (r.status === 0 || r.status === 2) { visualToLook = shots.length; continue; }
  }
  if (r.status === LOGIN_ONLY_EXIT) { loginOnlyWalks.push(label); if (label === "visual") visualToLook = readVisualPending().length; continue; }
  if (label === "visual" && r.status === 2) { visualToLook = readVisualPending().length; continue; }
  if (r.status !== 0) failedWalks.push(label);
}
// Only the carry-over, forms, live comparison, journeys and speed walks see live, and each says
// login-only only when live sent it to login, so only they can tell a login-only store from a preview
// that sends guests to login. Without one of them confirming it, it is a failure.
const LIVE_SEEN = ["carry-over", "forms", "live comparison", "journeys", "speed"];
if (loginOnlyWalks.length && !loginOnlyWalks.some((l) => LIVE_SEEN.includes(l))) {
  console.log(`\n${and(loginOnlyWalks)} found the store login-only, but no walk that opens live (${LIVE_SEEN.join(", ")}) ran and confirmed live does the same, so the preview may be what sends guests there. Counted as failed: run a full npm run deploy.`);
  failedWalks.push(...loginOnlyWalks.splice(0));
}
const passedWalks = (labels) => labels.filter((l) => !loginOnlyWalks.includes(l));
const allNotRun = [...notRun, ...loginOnlyWalks.map((l) => `${l} (the store is login-only)`)];
if (loginOnlyWalks.length) console.log(`\nNOT CHECKED: ${and(loginOnlyWalks)}, because the store is login-only and ${loginOnlyWalks.length === 1 ? "that walk runs" : "those walks run"} logged out. Not passed: check those pages by hand, logged in as a customer, and say so in the handover.`);
if (failedWalks.length) {
  console.log(`\nPushed to the ${TARGET_IS_LIVE ? "development store's live theme" : "preview"}, but ${failedWalks.join(" and ")} failed. Not ready to hand over: fix it, deploy again, then reflect (DEVOTE-KIT.md, "Reflect after every deploy").`);
  for (const l of ledger?.summary() || []) console.log(l);
  process.exit(1);
}
if (process.env.SKIP_QA === "1") {
  console.log("\nPushed and the walks passed, but QA guards and tests were SKIPPED (SKIP_QA=1), so this is not a full pass: it cannot be approved or released. Deploy again without SKIP_QA.");
  process.exit(1);
}
let commit = null;
try { commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch {}
const lane = SMALL ? { lane: "small", pages: PAGES } : SCOPE ? { lane: "scoped", pages: SCOPE.pages.all, templates: SCOPE.templates, dataOnly: SCOPE.dataOnly, notes: scopedNotes(SCOPE) } : {};
writeQaPass({ codeHash: PUSHED_HASH, store: STORE, theme: THEME, commit, visualPending: readVisualPending(), notRun: allNotRun, ...lane, ...(ledger?.skipped.length ? { skipped: ledger.skipped } : {}) });
if (SMALL) {
  const ran = and(passedWalks(["visual", "accessibility"]));
  console.log(`\nPushed to the ${TARGET_IS_LIVE ? "development store's live theme" : "preview"} by the fast lane. QA, code review, security review${ran ? `, and ${ran} on ${PAGES.join(", ")}` : ""} passed.`);
  console.log(`NOT CHECKED: ${allNotRun.join(", ")}. Say so in the handover.`);
  if (visualToLook) console.log(`${visualToLook} picture(s) changed or are new (parity/visual/pending.json). The person approving looks at each one.`);
  process.exit(0);
}
if (SCOPE) {
  const scoped = passedWalks(scopedWalks(SCOPE, { previewUrl: PREVIEW_URL, liveUrl: target.liveUrl, prelaunch: PRELAUNCH }).map(([l]) => l));
  const walked = SCOPE.pages.all.length ? (scoped.length ? ` ${scoped.join(", ")} on ${SCOPE.pages.all.join(", ")}` : " no page walk that could check this login-only store") : " no page walks (data only)";
  console.log(`\nPushed to the ${TARGET_IS_LIVE ? "development store's live theme" : "preview"} by the scoped lane. QA, code review, security review, and${walked} passed.`);
  console.log(`NOT CHECKED: ${allNotRun.join("; ")}. Say so in the handover.`);
  for (const n of scopedNotes(SCOPE).filter((n) => !n.startsWith("data only"))) console.log(`${n[0].toUpperCase()}${n.slice(1)}.`);
  if (visualToLook) console.log(`${visualToLook} picture(s) changed or are new (parity/visual/pending.json). The person approving looks at each one.`);
  process.exit(0);
}
const FULL_WALKS = ["carry-over", "forms", "SEO", "accessibility", "widths", "Safari, Firefox and phones", "visual", ...(PRELAUNCH ? [] : ["live comparison", "journeys"]), "speed"];
console.log(`\nPushed to the ${TARGET_IS_LIVE ? "development store's live theme" : "preview"}. ${and(["QA", "code review", "security review", ...passedWalks(FULL_WALKS)])} ${ledger?.skipped.length ? "passed on every page they ran on" : "all passed"}.`);
for (const l of ledger?.summary() || []) console.log(l);
if (allNotRun.length) console.log(`NOT CHECKED: ${allNotRun.join(", ")}${PRELAUNCH ? ` (live comparison and journeys: ${PRELAUNCH_WHY})` : ""}. Say so in the handover.`);
if (visualToLook) console.log(`${visualToLook} picture(s) changed or are new (parity/visual/pending.json). The person approving looks at each one; npm run approve asks them to confirm it.`);
