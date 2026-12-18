// The check ledger: a full deploy's page walks skip the pages that have not changed since they passed.
//
// Exists because a full `npm run deploy` ran every walk on every page even when the task touched one
// section, and live had passed the same checks the day before: a release of one new page took far
// longer than it should have (Rom, 10 Dec 2026: don't re-check what already passed).
//
// When a walk passes on a page, deploy records it in design/check-ledger.json (committed): the walk, the
// page, when, the theme it ran on, and the hash of every theme file the page depends on, line endings
// read as LF. A page depends on its own files (its template, the sections and blocks that template
// lists, the snippets they render and the assets they load, followed all the way down) and on the
// shared ones (layout, section groups, theme settings and everything they load, any file no template
// reaches, and anything a script can fetch from any page). The next full deploy runs each walk only on
// the pages with a changed file or no pass on record, and lists every other page as SKIPPED. A shared
// file that changed rechecks every page. Store content (products, menus, page text) is not seen.
//
// Locales: a change that only adds text keys rechecks only the pages that print one of them. A change
// to an existing value, a removed key, or a change this computer cannot compare rechecks every page.
//
// Never skipped: carry-over, forms and journeys (not page walks), a page whose template cannot be told
// (it depends on everything), a pass older than MAX_AGE_DAYS, from another store, from before launch or
// another address, or from another version of the walk, its settings or its tools. Walks compared with
// live (live comparison, speed) also key on live's copies of the same files, so a release to live reruns
// them. A page is recorded only when its walk passed, and visual checks a page again while it has
// changed pictures waiting for a person.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { execCli } from "./platform.mjs";
import { eolForms, hashFile, isText, CODE_GLOBS } from "./theme-sync.mjs";
import { differingValues, missingKeys, NOT_RENDERED, parseLocale } from "./locale-keys.mjs";
import { assetNamesOf, dynamicRefs, jsonRefs, liquidRefs, templateOfPath } from "./scoped-change.mjs";
import { pageList, pathList, speedPages } from "./qa/page-list.mjs";
import { WIDTHS as VISUAL_WIDTHS, slug } from "./qa/visual-walk.mjs";

export const LEDGER_FILE = "design/check-ledger.json";
export const MAX_AGE_DAYS = 7;
const DAY = 86400000;
const SNAPSHOTS = join("parity", "ledger", "locales");
const PENDING = join("parity", "visual", "pending.json");
const THEME_DIRS = ["layout", "sections", "snippets", "blocks", "assets", "templates", "templates/customers", "templates/metaobject", "config", "locales"];
const EDITOR_GLOBS = ["templates/*.json", "templates/customers/*.json", "templates/metaobject/*.json", "config/settings_data.json", "sections/*.json", "locales/*.json"];
const EDITOR = /^(templates\/(customers\/|metaobject\/)?[^/]+\.json|config\/settings_data\.json|sections\/[^/]+\.json|locales\/[^/]+\.json)$/;
const SCANNED = /\.(liquid|json|css|js|mjs|scss|svg|txt|xml)$/i;
const UNASSIGNED = /^(index|cart|search|404|list-collections|password|gift_card|robots\.txt|customers\/.+)$/;
const TOOLS = ["axe-core", "puppeteer-core", "playwright", "pixelmatch", "pngjs", "chrome-launcher"];
const T_FILTER = /\|\s*(?:t|translate)\b/g;
const LIQUID_TAG = /\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;
const T_LITERAL = /(['"])([^'"\s]+)\1(?:\s*\|\s*(?:strip_html|strip_newlines|strip|lstrip|rstrip|escape)\b)*\s*\|\s*(?:t|translate)\b/g;
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** A digest of a { path: hash } map, the same whatever order its keys are in. */
export const digestOf = (map) => sha(Object.keys(map).sort().map((k) => `${k}\0${map[k]}`).join("\n"));

function filesIn(dir) {
  const out = [];
  for (const d of THEME_DIRS) {
    const full = join(dir, d);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full)) if (statSync(join(full, f)).isFile()) out.push(`${d}/${f}`);
  }
  return out;
}

/**
 * The theme as a walk saw it, read once and in full when called. Each source is { dir, pick? }: a file
 * comes from the first source whose dir has it and whose pick accepts it. Hashes read line endings as LF.
 */
export function themeView(sources) {
  const where = new Map();
  for (const { dir, pick } of sources) for (const f of filesIn(dir)) if (!where.has(f) && (!pick || pick(f))) where.set(f, join(dir, f));
  const hashes = new Map(), texts = new Map();
  for (const [f, p] of where) {
    const { raw, lf } = eolForms(p);
    hashes.set(f, createHash("sha256").update(lf).digest("hex").slice(0, 20));
    if (SCANNED.test(f) && isText(f, raw)) texts.set(f, raw.toString("utf8"));
  }
  return {
    files: [...where.keys()].sort(),
    has: (f) => where.has(f),
    hash: (f) => hashes.get(f),
    text: (f) => texts.get(f) ?? null,
  };
}

const ofKind = (view, dir) => view.files.filter((f) => f.startsWith(`${dir}/`) && f.endsWith(".liquid") && !f.slice(dir.length + 1).includes("/"));

function assetNames(view) {
  const names = new Map();
  for (const f of view.files.filter((x) => x.startsWith("assets/"))) for (const n of assetNamesOf(f)) names.set(n, f);
  return names;
}

function liquidLinks(view, text) {
  const out = liquidRefs(text);
  for (const kind of Object.keys(dynamicRefs(text))) out.push(...ofKind(view, kind));
  if (/\bcontent_for_index\b/.test(text)) out.push(...ofKind(view, "sections"));
  return out;
}

function linksOf(view, f, assets) {
  const text = /^(locales|config)\//.test(f) ? null : view.text(f);
  if (text == null) return [];
  const out = [];
  if (/^(templates|sections)\/.*\.json$/.test(f)) out.push(...jsonRefs(text));
  if (f.endsWith(".liquid")) out.push(...liquidLinks(view, text));
  for (const token of text.match(/[\w@-][\w.@-]*\.[A-Za-z0-9]+/g) || []) if (assets.has(token)) out.push(assets.get(token));
  return [...new Set(out)].filter((p) => p !== f && view.has(p));
}

function graphOf(view) {
  const assets = assetNames(view);
  const links = new Map();
  const children = (f) => { if (!links.has(f)) links.set(f, linksOf(view, f, assets)); return links.get(f); };
  const closure = (starts) => {
    const seen = new Set(starts), queue = [...starts];
    while (queue.length) for (const c of children(queue.shift())) if (!seen.has(c)) { seen.add(c); queue.push(c); }
    return seen;
  };
  return { closure };
}

/** The template files that may draw a page: its own, a `?view=` one, or every one of its kind. Null when not known. */
export function templatesFor(view, path) {
  const t = String(path).split("?")[0] === "/robots.txt" ? "robots.txt" : templateOfPath(path);
  if (!t) return null;
  const fileOf = (n) => [`templates/${n}.json`, `templates/${n}.liquid`].find((p) => view.has(p));
  const kind = t === "robots.txt" ? t : t.split(".")[0];
  if (t !== kind && fileOf(t)) return [fileOf(t)];
  if (UNASSIGNED.test(kind)) return fileOf(kind) ? [fileOf(kind)] : null;
  const all = view.files.filter((p) => p.startsWith("templates/") && (templateKind(p) === kind || templateKind(p).startsWith(`${kind}.`)));
  return all.length ? all : null;
}

const templateKind = (p) => p.replace(/^templates\//, "").replace(/\.(json|liquid)$/, "");

/** The layout a template asks for: "theme" when it names none, "none" for none or false. */
function layoutOf(view, p) {
  const text = view.text(p) || "";
  if (p.endsWith(".liquid")) {
    const m = text.replace(NOT_RENDERED, "").match(/\{%-?\s*layout\s+(?:none\b|(['"])([^'"]+)\1)/);
    return !m ? "theme" : m[2] ?? "none";
  }
  const parsed = parseLocale(text);
  if (!parsed) return "unknown";
  const { layout } = parsed.data;
  return layout === false ? "none" : typeof layout === "string" ? layout : layout === undefined ? "theme" : "unknown";
}

/**
 * Files a script can fetch from any page, so they count as shared: an alternate template only a
 * `?view=` can reach (any alternate of a kind nothing is assigned to, or one drawn with another layout
 * or none, which is how a quick view or a script's data view is built), and a section a script names
 * for the Section Rendering API.
 */
function fetchable(view) {
  const alternates = view.files.filter((p) => {
    const name = templateKind(p);
    if (!p.startsWith("templates/") || name === "robots.txt" || !name.split("/").pop().includes(".")) return false;
    return UNASSIGNED.test(name.split(".")[0]) || layoutOf(view, p) !== "theme";
  });
  const named = new Set();
  for (const f of view.files) {
    const text = view.text(f);
    if (!text) continue;
    const scripts = /\.(js|mjs)(\.liquid)?$/.test(f) ? [text] : [...text.matchAll(/<script\b[\s\S]*?<\/script>/gi)].map((m) => m[0]);
    for (const js of scripts) for (const m of js.matchAll(/(['"`])([\w,-]+)\1/g)) for (const n of m[2].split(",")) named.add(n);
    for (const m of text.matchAll(/\bsections?(?:_id)?=([\w,-]+)/g)) for (const n of m[1].split(",")) named.add(n);
  }
  return [...alternates, ...[...named].map((n) => `sections/${n}.liquid`).filter((p) => view.has(p))];
}

function keysIn(view, files) {
  const keys = new Set();
  let dynamic = false;
  for (const f of files) {
    const text = f.endsWith(".liquid") ? view.text(f) : null;
    if (!text) continue;
    for (const [tag] of text.replace(NOT_RENDERED, "").matchAll(LIQUID_TAG)) {
      const literal = [...tag.matchAll(T_LITERAL)].map((m) => m[2]);
      for (const k of literal) keys.add(k);
      if ((tag.match(T_FILTER) || []).length > literal.length) dynamic = true;
    }
  }
  return { keys, dynamic };
}

/**
 * What every page depends on in one theme view. shared and locales are { path: hash }; page(path) gives
 * that page's own files as { path: hash }, the text keys its files print, and whether it builds a key
 * from a variable. A page no template can be found for owns every file that is not shared.
 */
export function dependencyMap(view) {
  const graph = graphOf(view);
  const roots = [...view.files.filter((f) => /^(layout|config)\//.test(f) || /^sections\/[^/]+\.json$/.test(f)), ...fetchable(view)];
  const fromLayout = graph.closure(roots);
  const reached = graph.closure(view.files.filter((f) => f.startsWith("templates/")));
  const isLocale = (f) => f.startsWith("locales/");
  const sharedFiles = view.files.filter((f) => !isLocale(f) && (fromLayout.has(f) || !reached.has(f)));
  const sharedSet = new Set(sharedFiles);
  const hashes = (files) => Object.fromEntries([...files].sort().map((f) => [f, view.hash(f)]));
  const sharedKeys = keysIn(view, sharedFiles);
  return {
    view,
    shared: hashes(sharedFiles),
    locales: hashes(view.files.filter(isLocale)),
    page(path) {
      const templates = templatesFor(view, path);
      const own = [...(templates ? graph.closure(templates) : view.files)].filter((f) => !sharedSet.has(f) && !isLocale(f));
      const k = templates ? keysIn(view, own) : { keys: new Set(), dynamic: true };
      return { own: hashes(own), everything: !templates, keys: new Set([...sharedKeys.keys, ...k.keys]), dynamic: sharedKeys.dynamic || k.dynamic };
    },
  };
}

function firstChange(before, now) {
  if (!before) return null;
  const f = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort().find((p) => before[p] !== now[p]);
  return f ? `${f} ${!(f in before) ? "was added" : !(f in now) ? "was removed" : "changed"}` : null;
}

/** Which text keys a locale file gained between two copies, or why the change is more than that. */
export function localeChange(before, after) {
  const b = parseLocale(before), a = parseLocale(after);
  if (!b || !a) return { why: "could not be read as JSON" };
  const removed = missingKeys(b.data, a.data), changed = differingValues(b.data, a.data);
  if (removed.length) return { why: `lost the text key ${removed[0]}` };
  if (changed.length) return { why: `changed the text of ${changed[0]}` };
  return { added: missingKeys(a.data, b.data) };
}

const snapshotPath = (root, hash) => join(root, SNAPSHOTS, `${hash}.json`);
function readSnapshot(root, hash) {
  try { return readFileSync(snapshotPath(root, hash), "utf8"); } catch { return null; }
}

function addedKeys({ data, entry, map, root }) {
  const before = data.files?.[entry.locales];
  if (!before) return { why: "a locale file changed since" };
  const added = [];
  for (const f of [...new Set([...Object.keys(before), ...Object.keys(map.locales)])].sort()) {
    if (before[f] === map.locales[f]) continue;
    if (!(f in map.locales)) return { why: `${f} was removed, and any page can show its text` };
    const old = f in before ? readSnapshot(root, before[f]) : "{}";
    if (old == null) return { why: `${f} changed, and this computer has no copy of it from the last pass to tell whether it only added text keys` };
    const c = localeChange(old, map.view.text(f));
    if (c.why) return { why: `${f} ${c.why}, which any page can show` };
    added.push(...c.added.map((k) => ({ f, k })));
  }
  return { added };
}

function localeReason(args, state) {
  if (args.entry.locales === digestOf(args.map.locales)) return null;
  const r = addedKeys(args);
  if (r.why) return r.why;
  if (!r.added.length) return null;
  if (state.dynamic) return `${r.added[0].f} gained text keys, and this page builds a text key from a variable`;
  const hit = r.added.find(({ k }) => k.startsWith("shopify.") || [...state.keys].some((u) => u === k || u.startsWith(`${k}.`) || k.startsWith(`${u}.`)));
  return hit ? `${hit.f} gained ${hit.k}, which this page prints` : null;
}

function themeReason(data, entry, state, map) {
  if (entry.shared !== digestOf(map.shared)) return `${firstChange(data.files?.[entry.shared], map.shared) || "a shared file changed"} (a file every page shares)`;
  if (entry.own !== digestOf(state.own)) return firstChange(data.files?.[entry.own], state.own) || "one of its files changed";
  return null;
}

function liveReason(data, entry, page, live) {
  const shared = { ...live.shared, ...live.locales }, own = live.page(page).own;
  if (entry.liveShared !== digestOf(shared)) return `${firstChange(data.files?.[entry.liveShared], shared) || "a shared file changed"} on the live theme (a file every page shares)`;
  if (entry.liveOwn !== digestOf(own)) return `${firstChange(data.files?.[entry.liveOwn], own) || "one of its files changed"} on the live theme`;
  return null;
}

function staleness({ data, entry, page, preview, live, walkHash, store, now, root, pictures, pending }) {
  if (!entry) return "no pass on record";
  if (pending?.has(page)) return "it has changed pictures from an earlier deploy still waiting for a person";
  if (entry.store !== store) return `its last pass was on ${entry.store}`;
  if (!(now - Date.parse(entry.at) < MAX_AGE_DAYS * DAY)) return `its last pass is ${MAX_AGE_DAYS} or more days old`;
  if (entry.walk !== walkHash) return "the walk, its settings or its tools changed since its last pass";
  const pic = pictures?.(page);
  if (pic && entry.pictures !== digestOf(pic)) return "its approved screenshots changed since its last pass";
  const state = preview.page(page);
  return themeReason(data, entry, state, preview)
    || localeReason({ data, entry, map: preview, root }, state)
    || (live ? liveReason(data, entry, page, live) : null);
}

/**
 * Which of pages a walk must check, and which it may skip as unchanged since their last pass.
 * needsLive: the walk compares with live, so it needs live (a dependencyMap); without one every page runs.
 * @returns {{ run: string[], skipped: { walk: string, page: string, at: string, theme: string }[], why: Map<string, string> }}
 */
export function planPages({ data = {}, walk, label, pages, preview, live = null, needsLive = false, walkHash, store, now = Date.now(), recheckAll = false, root, pictures, pending }) {
  const passes = data.passes?.[walk] || {};
  const run = [], skipped = [], why = new Map();
  for (const page of pages) {
    const entry = passes[page];
    const reason = recheckAll ? "--recheck-all ignores the ledger"
      : needsLive && !live ? "the live theme could not be read, and this walk compares with it"
      : staleness({ data, entry, page, preview, live: needsLive ? live : null, walkHash, store, now, root, pictures, pending });
    if (reason) { run.push(page); why.set(page, reason); }
    else skipped.push({ walk: label, page, at: entry.at, theme: entry.theme });
  }
  return { run, skipped, why };
}

function saveSnapshots(root, map) {
  for (const [f, hash] of Object.entries(map.locales)) {
    const p = snapshotPath(root, hash);
    if (existsSync(p)) continue;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, map.view.text(f) ?? "");
  }
}

/** The ledger with a pass recorded for each of pages. Saves the locale copies a later add-only check compares with. */
export function recordPages(data, { walk, pages, preview, live = null, walkHash, store, theme, at, root, pictures }) {
  saveSnapshots(root, preview);
  const files = { ...(data.files || {}) };
  const keep = (map) => { const d = digestOf(map); files[d] = map; return d; };
  const entries = {};
  for (const page of pages) {
    const e = { at, store, theme: String(theme), walk: walkHash, own: keep(preview.page(page).own), shared: keep(preview.shared), locales: keep(preview.locales) };
    const pic = pictures?.(page);
    if (pic) e.pictures = digestOf(pic);
    if (live) Object.assign(e, { liveOwn: keep(live.page(page).own), liveShared: keep({ ...live.shared, ...live.locales }) });
    entries[page] = e;
  }
  return { ...data, passes: { ...(data.passes || {}), [walk]: { ...(data.passes?.[walk] || {}), ...entries } }, files };
}

/** design/check-ledger.json, or an empty ledger and why when there is none or it cannot be read. */
export function readLedger(root) {
  const p = join(root, LEDGER_FILE);
  if (!existsSync(p)) return { data: {}, problem: null };
  try {
    const data = JSON.parse(readFileSync(p, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not a JSON object");
    return { data, problem: null };
  } catch (e) {
    return { data: {}, problem: `${LEDGER_FILE} could not be read (${String(e.message).split("\n")[0]})` };
  }
}

const sorted = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

/** Writes the ledger, dropping passes too old to use and file lists no pass refers to. */
export function writeLedger(root, data, now = Date.now()) {
  const passes = {};
  for (const [walk, pages] of Object.entries(data.passes || {})) {
    const fresh = Object.entries(pages).filter(([, e]) => now - Date.parse(e.at) < MAX_AGE_DAYS * DAY);
    if (fresh.length) passes[walk] = sorted(Object.fromEntries(fresh));
  }
  const used = new Set(Object.values(passes).flatMap((pages) => Object.values(pages).flatMap((e) => [e.own, e.shared, e.locales, e.liveOwn, e.liveShared])));
  const files = sorted(Object.fromEntries(Object.entries(data.files || {}).filter(([d]) => used.has(d)).map(([d, m]) => [d, sorted(m)])));
  const out = { about: `Written by npm run deploy (scripts/check-ledger.mjs) when a walk passes on a page. Never edit it by hand; delete it to check every page again.`, passes: sorted(passes), files };
  mkdirSync(dirname(join(root, LEDGER_FILE)), { recursive: true });
  writeFileSync(join(root, LEDGER_FILE), JSON.stringify(out, null, 2) + "\n");
}

function importsOf(root, file) {
  const p = join(root, file);
  if (!existsSync(p)) return [];
  const text = readFileSync(p, "utf8");
  const specs = [...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?["'](\.{1,2}\/[^"']+)["']/g)].map((m) => m[1]);
  return specs.map((s) => posix.normalize(posix.join(posix.dirname(file), s)));
}

function moduleTree(root, script) {
  const seen = new Set([script]), queue = [script];
  while (queue.length) for (const m of importsOf(root, queue.shift())) if (!seen.has(m)) { seen.add(m); queue.push(m); }
  return [...seen].sort();
}

function toolVersion(root, pkg) {
  try { return JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")).version || "?"; } catch { return "none"; }
}

const hashOr = (root, f) => (existsSync(join(root, f)) && statSync(join(root, f)).isFile() ? hashFile(join(root, f)) : "none");

const origin = (u) => { try { return new URL(u).origin; } catch { return ""; } };

/**
 * A walk's version: its script and every module it imports, its settings files, the env that narrows
 * it, whether the store has launched, the sites it opens, and the tools it runs.
 */
export function walkHash(root, def, env = {}) {
  const parts = [
    ...moduleTree(root, def.script).map((f) => `${f}\0${hashOr(root, f)}`),
    ...(def.config || []).map((f) => `${f}\0${hashOr(root, f)}`),
    ...(def.scope || []).map((k) => `env ${k}=${env[k] ?? ""}`),
    `env PRELAUNCH=${env.PRELAUNCH ?? ""}`, `preview ${origin(env.PREVIEW_URL)}`, `live ${origin(env.LIVE_URL)}`,
    ...TOOLS.map((t) => `tool ${t}@${toolVersion(root, t)}`),
  ];
  return sha(parts.join("\n"));
}

function readJson(root, f) {
  try { return JSON.parse(readFileSync(join(root, f), "utf8")); } catch { return null; }
}
const leftOut = (root, f) => (readJson(root, f)?.skip || []).map(String);
const without = (pages, skip) => pages.filter((p) => !skip.some((k) => p.startsWith(k)));
const seoListed = (root) => readJson(root, "design/seo-pages.json")?.pages || null;

/** The page walks the ledger knows: each one's page list (as the walk itself reads it) and what keys its version. */
export const LEDGER_WALKS = {
  "scripts/qa/seo-walk.mjs": {
    name: "seo-walk", env: "SEO_PAGES", whole: true, config: ["design/seo-pages.json", "scripts/qa/seo-walk-baseline.json"], scope: ["SEO_BRAND", "SEO_LINK_CAP"],
    pages: (root, env) => {
      const listed = env.SEO_PAGES ? pathList(env.SEO_PAGES, "SEO_PAGES") : seoListed(root);
      if (!listed?.length) return null;
      return existsSync(join(root, "templates", "robots.txt.liquid")) ? [...listed, "/robots.txt"] : listed;
    },
  },
  "scripts/qa/a11y-walk.mjs": {
    name: "a11y-walk", env: "A11Y_PAGES", config: ["scripts/qa/a11y-baseline.json", "design/a11y.json"],
    pages: (root, env) => (env.A11Y_PAGES || existsSync(join(root, "design", "seo-pages.json")) ? pageList("A11Y_PAGES", { root, env }) : null),
  },
  "scripts/qa/widths-walk.mjs": {
    name: "widths-walk", env: "WIDTH_PAGES", config: ["design/widths.json"],
    pages: (root, env) => pageList(env.WIDTH_PAGES ? "WIDTH_PAGES" : "BUTTON_PAGES", { root, env, states: false }),
  },
  "scripts/qa/browsers-walk.mjs": {
    name: "browsers-walk", env: "BROWSERS_PAGES", config: ["design/widths.json"], scope: ["BROWSERS_ENGINES"],
    pages: (root, env) => pageList("BROWSERS_PAGES", { root, env, states: false }),
  },
  "scripts/qa/visual-walk.mjs": {
    name: "visual-walk", env: "VISUAL_PAGES", config: ["design/visual.json"], pictures: true,
    pages: (root, env) => without(pageList("VISUAL_PAGES", { root, env }), leftOut(root, "design/visual.json")),
  },
  "scripts/qa/live-compare-walk.mjs": {
    name: "live-compare-walk", env: "LIVE_PAGES", config: ["design/live-compare.json"], live: true,
    pages: (root, env) => without(pageList("LIVE_PAGES", { root, env }), leftOut(root, "design/live-compare.json")),
  },
  "scripts/qa/speed-walk.mjs": {
    name: "speed-walk", env: "SPEED_PAGES", live: true, scope: ["RUNS"],
    pages: (root, env) => speedPages(seoListed(root) || [], env.SPEED_PAGES || ""),
  },
};

const day = (at) => String(at).slice(0, 10);

/** One line per skipped page, in the words the output and the handover use. */
export function skippedLines(skipped, indent = "  ") {
  const w = Math.max(0, ...skipped.map((s) => s.page.length));
  return skipped.map((s) => `${indent}${s.page.padEnd(w)}  SKIPPED (unchanged since ${s.walk} pass on ${day(s.at)}, theme ${s.theme})`);
}

/** The skipped pages, one line per walk, for the end of a deploy and for the approver. */
export function skippedSummary(skipped) {
  const byWalk = new Map();
  for (const s of skipped) byWalk.set(s.walk, [...(byWalk.get(s.walk) || []), s]);
  return [...byWalk].map(([walk, list]) => `  ${walk}: ${list.map((s) => `${s.page} (pass on ${day(s.at)}, theme ${s.theme})`).join(", ")}`);
}

function planLines(plan) {
  const { label, pages, run, skipped, why } = plan;
  if (!run.length) return [`${label}: SKIPPED on every page. Nothing it checks changed since it last passed on each one, so it did not run, and this deploy is not a new pass of it:`, ...skippedLines(skipped)];
  const byReason = new Map();
  for (const p of run) byReason.set(why.get(p), [...(byReason.get(why.get(p)) || []), p]);
  const head = run.length === pages.length ? `Check ledger: ${label} checks every page.` : `Check ledger: ${label} checks ${run.length} of ${pages.length} pages; the others have not changed since they passed.`;
  return [head, ...[...byReason].map(([r, ps]) => `  checking ${ps.join(", ")}: ${r}`), ...skippedLines(skipped)];
}

function pendingPages(root, pages, { missing = pages } = {}) {
  if (!existsSync(join(root, PENDING))) return missing;
  let shots;
  try { shots = JSON.parse(readFileSync(join(root, PENDING), "utf8")).shots || []; } catch { return pages; }
  const pending = new Set(shots);
  return pages.filter((p) => VISUAL_WIDTHS.some((w) => pending.has(slug(p, w))));
}

function clearPending(root, now) {
  mkdirSync(dirname(join(root, PENDING)), { recursive: true });
  writeFileSync(join(root, PENDING), JSON.stringify({ at: new Date(now).toISOString(), shots: [] }, null, 2) + "\n");
}

const pictureHashes = (root) => (page) => Object.fromEntries(VISUAL_WIDTHS.map((w) => [slug(page, w), hashOr(root, `design/visual-baseline/${slug(page, w)}.png`)]));

function pulledView(run, { store, theme, globs }, sources) {
  const dir = mkdtempSync(join(tmpdir(), `ledger-${theme}-`));
  try {
    run(["theme", "pull", "--store", store, "--theme", String(theme), "--path", dir, ...globs.flatMap((g) => ["--only", g])]);
    if (!filesIn(dir).length) throw new Error("the pull brought back no files");
    return themeView(sources(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const forget = (data, walk, pages) => ({ ...data, passes: { ...data.passes, [walk]: Object.fromEntries(Object.entries(data.passes?.[walk] || {}).filter(([p]) => !pages.includes(p))) } });

const shopify = (args) => execCli("shopify", args, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
const firstLine = (e) => String(e?.message || e).split("\n")[0];

function off(why) {
  return { notes: [`Check ledger not used: ${why}. Every page is checked, and nothing is recorded.`], skipped: [], plan: () => null, record: () => {}, summary: () => [] };
}

/**
 * The ledger for one full deploy, after the push. plan(script, label, env) says which pages a walk
 * checks: null for a walk the ledger does not manage (it runs as before); none: true when every page
 * is skipped (do not run it); env narrows it to the pages that run. record(plan, status) records the
 * passes once the walk has run. codeChanged: the repo's code is no longer what was pushed.
 */
export function openLedger({ root, store, theme, liveTheme = null, recheckAll = false, codeChanged = false, env = process.env, run = shopify, now = Date.now() }) {
  if (codeChanged) return off("the code changed after it was pushed, so what the walks see is not what the repo holds");
  const trying = Object.keys(env).filter((k) => /_TRY_(CSS|JS)$/.test(k) && env[k]);
  if (trying.length) return off(`${trying.join(", ")} is set, so the walks check a changed page`);
  let preview;
  try { preview = dependencyMap(pulledView(run, { store, theme, globs: EDITOR_GLOBS }, (dir) => [{ dir, pick: (f) => EDITOR.test(f) }, { dir: root, pick: (f) => !EDITOR.test(f) }])); }
  catch (e) { return off(`could not read the preview's templates and settings (${firstLine(e)})`); }
  let { data, problem } = readLedger(root);
  const notes = [];
  if (problem) notes.push(`${problem}: every page is checked, and it is written again as the walks pass.`);
  if (recheckAll) notes.push("Check ledger ignored (--recheck-all): every walk checks every page, and each pass is recorded again.");
  let live, liveWhy = null, wrote = false;
  const liveMap = () => {
    if (live !== undefined) return live;
    if (!liveTheme) { liveWhy = "there is no live Shopify theme to compare with yet"; return (live = null); }
    try { live = dependencyMap(pulledView(run, { store, theme: liveTheme, globs: [...CODE_GLOBS, ...EDITOR_GLOBS] }, (dir) => [{ dir }])); }
    catch (e) { liveWhy = `could not read the live theme (${firstLine(e)})`; live = null; }
    return live;
  };
  const skipped = [];
  return {
    notes, skipped,
    plan(script, label, walkEnv = {}) {
      const def = LEDGER_WALKS[script];
      if (!def) return null;
      const e = { ...env, ...walkEnv };
      let pages;
      try { pages = def.pages(root, e); } catch { return null; }
      if (!pages?.length) return null;
      const lv = def.live ? liveMap() : null;
      const hash = walkHash(root, { ...def, script }, e);
      const pictures = def.pictures ? pictureHashes(root) : undefined;
      const pending = def.pictures ? new Set(pendingPages(root, pages, { missing: [] })) : undefined;
      const r = planPages({ data, walk: def.name, label, pages, preview, live: lv, needsLive: Boolean(def.live), walkHash: hash, store, now, recheckAll, root, pictures, pending });
      const all = def.whole && r.run.length;
      const plan = { def, label, pages, run: all ? pages : r.run, skipped: all ? [] : r.skipped, why: r.why, hash, live: lv, pictures };
      if (all) for (const p of pages) if (!r.why.has(p)) r.why.set(p, "SEO compares pages with each other, so it checks all of them when one changed");
      plan.none = !plan.run.length;
      plan.env = plan.run.length && plan.run.length < pages.length ? { [def.env]: plan.run.join(",") } : {};
      plan.lines = [...planLines(plan), ...(def.live && !lv && liveWhy ? [`  (${liveWhy}, so it is not recorded either)`] : [])];
      if (plan.none && def.pictures) clearPending(root, now);
      skipped.push(...plan.skipped);
      return plan;
    },
    record(plan, status) {
      if (!plan || plan.none || (plan.def.live && !plan.live)) return;
      const waiting = plan.def.pictures && status === 2 ? pendingPages(root, plan.run) : [];
      const passed = status === 0 ? plan.run : plan.def.pictures && status === 2 ? plan.run.filter((p) => !waiting.includes(p)) : [];
      if (waiting.length) data = forget(data, plan.def.name, waiting);
      if (!passed.length && !waiting.length) return;
      data = recordPages(data, { walk: plan.def.name, pages: passed, preview, live: plan.live, walkHash: plan.hash, store, theme, at: new Date().toISOString(), root, pictures: plan.pictures });
      writeLedger(root, data, Date.now());
      wrote = true;
    },
    summary() {
      const out = skipped.length ? ["SKIPPED as unchanged since their last pass (design/check-ledger.json), so not checked again on this deploy:", ...skippedSummary(skipped)] : [];
      return wrote ? [...out, `Commit ${LEDGER_FILE}.`] : out;
    },
  };
}
