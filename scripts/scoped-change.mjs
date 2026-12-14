// The scoped lane: which walks a change can affect, and on which pages.
//
// Exists because deploy had two lanes: --small (one file, a few lines) and the full run, every walk on
// every page, about an hour that often ended in Shopify's 429 and NOT CHECKED. A task that differed
// from live only in a few data files, or added one section to one template, took the full run, which
// mostly re-measured live code that had already passed (Rom, 30 Nov 2026: re-running the full walks
// for a simple addition "is just a waste of time and token").
//
// `npm run deploy -- --scoped` diffs the repo against live as --small does, follows each changed
// section, snippet, block, template or asset up to the templates that render it (render, include,
// section, sections, content_for 'block', and the section and block types in template JSON), takes
// those templates' pages from design/seo-pages.json and design/state-pages.json (alternate templates
// from design/template-pages.json), and runs only the walks the change can affect, on those pages.
// Anything shared takes the full run, and deploy says why in one line: layout, config, locales,
// section groups, the header, footer, cart drawer, product card or price, an asset layout loads, a
// change that reaches more than MAX_TEMPLATE_KINDS kinds of template (product, collection, page...), or a
// file no page can be found for.
// A walked page must be proven to render its template: a default template whose kind also has
// alternates (page.json beside page.about.json) needs its page named in design/template-pages.json,
// because /pages/x in the lists may use page.about. A named page is trusted only once the Admin API
// catalogue (scripts/qa/catalogue.mjs) shows that page is assigned that template (mappingProof): a
// wrong entry, or one gone stale when the merchant reassigned the page, takes the full run. Any template or settings JSON that differs from
// live (the theme editor's work: colours, fonts, sections) takes the full run too.
// Asset data files (JSON and the like) are followed like any asset. One no theme file names (its URL is
// built by a script) needs no page walks: it must parse, and the QA pass lists it as "data only, check
// the data". Journeys run for any change on a product, collection, cart or search page, and speed for
// any asset change or a changed section with its own CSS or JS, whatever the changed lines say.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { FIXED_STATE_PAGES, MISSING_PATH } from "./qa/page-list.mjs";
import { FORM_APP_SCRIPTS, FORM_HOSTS } from "./qa/forms-walk.mjs";
import { MONEY } from "./small-change.mjs";
import { AUTH_COMMAND } from "./qa/catalogue.mjs";
import { hashFile } from "./theme-sync.mjs";

export const MAX_TEMPLATE_KINDS = 4;
const DIRS = ["layout", "sections", "snippets", "blocks", "templates", "templates/customers", "templates/metaobject", "assets"];
const TEXT = /\.(liquid|json|css|js|mjs|scss|svg)$/i;
// .json.liquid is code (Liquid runs in it), never data
const DATA_ONLY = /^assets\/.*\.(json|txt|csv|xml|geojson|pdf)$/i;
// Kinds of page where a shopper clicks through: any change on them runs the journeys walk.
const SHOPPING = new Set(["product", "collection", "list-collections", "cart", "search"]);
const INLINE_CODE = /\{%-?\s*(style|stylesheet|javascript)\b|<style\b|<script\b/i;
const SHARED = /(^|[-_.])(header|footer|cart[-_]?drawer|mini[-_]?cart|cart[-_]?notification|cards?|prices?)([-_.]|$)/i;
const SHARED_WHAT = "a shared piece (header, footer, cart drawer, product card or price) on many pages";
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
// What a change touches, read from its path and changed lines. Each one errs toward running the walk.
const JOURNEY = /product[-_]?form|form\s+['"]product|variant|cart|checkout|search|menu|drawer|facet|filter\.v\.|collection\.filters|sort_by|paginate|quantity/i;
const FORM = new RegExp(`\\{%-?\\s*form\\b|\\bform\\s+['"]|<form\\b|data-replaces-form|newsletter|contact|<iframe\\b|${[...FORM_HOSTS, ...Object.keys(FORM_APP_SCRIPTS)].map(esc).join("|")}`, "i");
const MEDIA = /image_url|image_tag|img_url|<img\b|<picture\b|<source\b|<video\b|video_tag|external_video|media_tag|<iframe\b|stylesheet_tag|script_tag|<script\b|<link\b|<style\b|asset_url|asset_img_url|inline_asset_content|preload_tag|\{%-?\s*(style|stylesheet|javascript)\b|srcset|fetchpriority|loading=|font_face|font_url|background(-image)?\s*:/i;

function themeFiles(root) {
  const out = {};
  for (const d of DIRS) {
    const dir = join(root, d);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!statSync(join(dir, f)).isFile()) continue;
      out[`${d}/${f}`] = TEXT.test(f) ? readFileSync(join(dir, f), "utf8") : null;
    }
  }
  return out;
}

/** The files a template or section group JSON places: each "type" as a section and as a theme block. */
export function jsonRefs(text) {
  return [...text.matchAll(/"type"\s*:\s*"([^"]+)"/g)].flatMap((m) => [`sections/${m[1]}.liquid`, `blocks/${m[1]}.liquid`]);
}

/** The files a Liquid file names in render, include, section, sections and content_for 'block' tags. */
export function liquidRefs(text) {
  const out = [];
  for (const m of text.matchAll(/\b(?:render|include)\s+['"]([^'"]+)['"]/g)) out.push(`snippets/${m[1]}.liquid`);
  for (const m of text.matchAll(/\bsection\s+['"]([^'"]+)['"]/g)) out.push(`sections/${m[1]}.liquid`);
  for (const m of text.matchAll(/\bsections\s+['"]([^'"]+)['"]/g)) out.push(`sections/${m[1]}.json`);
  // type: may come after id: or on a later line; the arguments run to the tag's end (or on, in a
  // {% liquid %} block, which only adds links: more pages, never fewer)
  for (const m of text.matchAll(/\bcontent_for\s+['"]block['"]([^%]*)/g)) {
    const type = m[1].match(/\btype\s*:\s*['"]([^'"]+)['"]/);
    if (type) out.push(`blocks/${type[1]}.liquid`);
  }
  return out;
}

const LIQUID_COMMENTS = /\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}|\{%-?\s*#[^%]*-?%\}/g;

/**
 * The kinds of file a Liquid file draws by a name held in a variable, each with the tag that does it.
 * Comments draw nothing, a bare tag name is a tag only at the start of a line in {% liquid %}, and
 * {% render block %} draws an app block, not a snippet.
 */
export function dynamicRefs(liquid) {
  const out = {};
  const text = liquid.replace(LIQUID_COMMENTS, "");
  const tags = [...text.matchAll(/\{%-?\s*(render|include|section)\s+(?!['"]|block\s*-?%\})[A-Za-z_]/g)].map((m) => m[1]);
  for (const block of text.matchAll(/\{%-?\s*liquid\b([\s\S]*?)-?%\}/g)) {
    for (const m of block[1].matchAll(/^[ \t]*(render|include|section)[ \t]+(?!['"]|block[ \t]*$)[A-Za-z_]/gm)) tags.push(m[1]);
  }
  for (const tag of tags) out[tag === "section" ? "sections" : "snippets"] ??= `{% ${tag} <variable> %}`;
  if (/\bcontent_for\s+['"]block['"][^%]*?\btype\s*:\s*(?!['"])[A-Za-z_]/.test(text)) out.blocks ??= "{% content_for 'block', type: <variable> %}";
  return out;
}

/** The names an asset is loaded by ('x.css' | asset_url, url(x.woff2)): a .liquid or .scss.liquid asset is served under another. */
export const assetNamesOf = (file) => {
  const base = file.slice("assets/".length);
  return [...new Set([base, base.replace(/\.liquid$/, ""), base.replace(/\.scss\.liquid$/, ".scss.css")])];
};

/** Who renders what: parentsOf(file) lists the files that render, place or load it. */
export function themeGraph(root) {
  const files = themeFiles(root);
  const parents = new Map(), dynamic = {};
  const link = (child, parent) => { if (child in files && child !== parent) (parents.get(child) || parents.set(child, new Set()).get(child)).add(parent); };
  for (const [f, text] of Object.entries(files)) {
    if (text == null || f.startsWith("assets/")) continue;
    if (f.endsWith(".json")) {
      for (const c of jsonRefs(text)) link(c, f);
      continue;
    }
    for (const [kind, tag] of Object.entries(dynamicRefs(text))) dynamic[kind] ??= `${tag} in ${f}`;
    for (const c of liquidRefs(text)) link(c, f);
  }
  // An asset is loaded by name ('x.css' | asset_url, url(x.woff2) in a stylesheet). Looked up only for
  // the assets a change reaches, since scanning every file for every asset is slow on a big theme.
  const assetParents = (a) => {
    const names = assetNamesOf(a);
    const re = new RegExp(`(^|[^\\w.-])(${names.map(esc).join("|")})($|[^\\w.-])`);
    return Object.entries(files).filter(([f, t]) => t != null && f !== a && !f.endsWith(".json") && re.test(t)).map(([f]) => f);
  };
  const cache = new Map();
  return {
    has: (f) => f in files,
    dynamic: (f) => dynamic[f.split("/")[0]] || null,
    templates: Object.keys(files).filter((f) => f.startsWith("templates/")).map(templateName),
    text: (f) => files[f] ?? null,
    parentsOf(f) {
      if (!f.startsWith("assets/")) return [...(parents.get(f) || [])];
      if (!cache.has(f)) cache.set(f, assetParents(f));
      return cache.get(f);
    },
  };
}

// "product.rv" from templates/product.rv.json; "cart.app.json" from templates/cart.app.json.liquid, a data view.
const templateName = (f) => f.replace(/^templates\//, "").replace(/\.json$|\.liquid$/, "");
const DATA_VIEW = /\.(json|js|xml|txt|css)$/;
// The alternates of a default template: page.about and page.x for page. None for an alternate itself.
const alternatesOf = (names, t) => (t.includes(".") ? [] : names.filter((n) => n.startsWith(`${t}.`)).sort());

/** Up from one file to the templates that render it, or why it is shared. */
function reach(graph, start) {
  const seen = new Set([start]), queue = [start], templates = new Set();
  while (queue.length) {
    const n = queue.shift();
    const via = n === start ? start : `${start} reaches ${n}`;
    if (n.startsWith("layout/")) return { shared: `${via}, which is on every page` };
    if (/^sections\/[^/]+\.json$/.test(n)) return { shared: `${via}, a section group that layout puts on every page` };
    if (/^(sections|snippets|blocks)\//.test(n) && SHARED.test(n.split("/").pop().replace(/\..*$/, ""))) return { shared: `${n === start ? `${start} is` : `${via},`} ${SHARED_WHAT}` };
    if (n.startsWith("templates/")) { templates.add(templateName(n)); continue; }
    const dyn = graph.dynamic?.(n);
    if (dyn) return { shared: `${n === start ? start : `${via}, which`} may be drawn by ${dyn}, a name held in a variable, so the pages that show it are not known` };
    for (const p of graph.parentsOf(n)) if (!seen.has(p)) { seen.add(p); queue.push(p); }
  }
  return { templates: [...templates] };
}

/** The template a page path is drawn with (`?view=x` picks the alternate one), or null. */
export function templateOfPath(path) {
  const [raw, query = ""] = String(path).split("?");
  const p = raw.replace(/\/+$/, "") || "/";
  const type = p === "/" ? "index"
    : p.startsWith(MISSING_PATH) ? "404"
    : /^\/(collections\/[^/]+\/)?products\/[^/]+$/.test(p) ? "product"
    : p === "/collections" ? "list-collections"
    : /^\/collections\/[^/]+(\/[^/]+)?$/.test(p) ? "collection"
    : /^\/pages\/[^/]+$/.test(p) ? "page"
    : /^\/blogs\/[^/]+(\/tagged\/[^/]+)?$/.test(p) ? "blog"
    : /^\/blogs\/[^/]+\/[^/]+$/.test(p) ? "article"
    : { "/search": "search", "/cart": "cart", "/account/login": "customers/login", "/account/register": "customers/register", "/password": "password" }[p] || null;
  const view = new URLSearchParams(query).get("view");
  return type && view ? `${type}.${view}` : type;
}

const real = (p) => typeof p === "string" && p.startsWith("/") && !/FILL-IN/.test(p);
function readJson(root, f) {
  const p = join(root, "design", f);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
}

/** design/seo-pages.json, design/state-pages.json and design/template-pages.json. */
export function readPageLists(root) {
  return {
    seo: (readJson(root, "seo-pages.json")?.pages || []).filter(real),
    states: (readJson(root, "state-pages.json")?.pages || []).map((p) => p?.path).filter(real),
    map: readJson(root, "template-pages.json") || {},
  };
}

/**
 * A template's pages: every one for the page walks, the SEO ones, and one to stand for it. An
 * alternate template nobody listed in design/template-pages.json is opened with ?view=<suffix> on its
 * kind's page, which Shopify draws with that template whatever the resource is assigned.
 */
export function templatePages(template, { seo = [], states = [], map = {}, alternates = [] } = {}) {
  const listed = [].concat(map[template] || []).filter(real);
  if (listed.length) return { all: listed, seo: listed, one: listed[0], listed: true };
  const dot = template.indexOf(".");
  if (dot > 0) {
    // ?view= draws the template whatever the resource is assigned, so any page of the kind will do
    const kind = [...seo, ...states, ...Object.values(map).flat()].find((p) => real(p) && templateOfPath(p) === template.slice(0, dot));
    const page = kind && `${kind}${kind.includes("?") ? "&" : "?"}view=${encodeURIComponent(template.slice(dot + 1))}`;
    return { all: page ? [page] : [], seo: [], one: page };
  }
  // A page of this kind in the lists may be assigned one of the alternates, so it proves nothing
  if (alternates.length) return { all: [], seo: [], one: undefined, alternates };
  const elsewhere = new Set(Object.entries(map).filter(([t]) => t !== template).flatMap(([, v]) => [].concat(v)));
  const pick = (list) => list.filter((p) => templateOfPath(p) === template && !elsewhere.has(p));
  const s = pick(seo);
  const all = [...new Set([...s, ...pick(states), ...pick(FIXED_STATE_PAGES.map((f) => f.path))])];
  return { all, seo: s, one: s[0] || all[0] };
}

function sharedPath(p) {
  if (p.startsWith("layout/")) return `${p} is the layout, on every page`;
  if (p.startsWith("config/")) return `${p} is theme settings, read on every page`;
  if (p.startsWith("locales/")) return `${p} holds text any page can show`;
  if (/^sections\/[^/]+\.json$/.test(p)) return `${p} is a section group (header, footer or the like), on every page`;
  if (!/^(sections|snippets|blocks|templates|assets)\//.test(p)) return `${p} is not a section, snippet, block, template or asset, so the pages that show it are not known`;
  return null;
}

function changedText(root, c) {
  if (c.isNew) return TEXT.test(c.path) && existsSync(join(root, c.path)) ? readFileSync(join(root, c.path), "utf8").split("\n") : [];
  return [...(c.added || []), ...(c.removed || [])];
}

/** Data files that must parse before they go anywhere: "path: why" for each that does not. */
export function dataErrors(root, changes) {
  return changes.filter((c) => DATA_ONLY.test(c.path) && /\.json$/i.test(c.path)).flatMap((c) => {
    try { JSON.parse(readFileSync(join(root, c.path), "utf8")); return []; } catch (e) { return [`${c.path}: ${String(e.message).split("\n")[0]}`]; }
  });
}

/** templates/metaobject/*.json under dir: editor-owned, and outside deploy's own editor-file list. */
export function metaobjectTemplatesIn(dir) {
  const d = join(dir, "templates", "metaobject");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).sort().map((f) => `templates/metaobject/${f}`) : [];
}

// Kinds the catalogue reads templates for, the handle in their path, and kinds nothing can be assigned
// another template for (only ?view= draws their alternates).
const CATALOGUED = { product: /\/products\/([^/?#]+)/, collection: /^\/collections\/([^/?#]+)/, page: /^\/pages\/([^/?#]+)/ };
const UNASSIGNED = /^(index|cart|search|404|list-collections|password|customers\/.+)$/;
const plural = { article: "articles", blog: "blogs" };

/**
 * Why a page named in design/template-pages.json cannot be trusted to use its template, or null when
 * every one is proven: by ?view=, by a kind nothing can be reassigned, or by the Admin API catalogue's
 * templateSuffix for that handle. Could not check is never a pass.
 */
export function mappingProof(mapped, cat, store = "<store>.myshopify.com") {
  const unread = !cat?.ok ? `the catalogue could not be read (${cat?.miss || "no catalogue"})`
    : cat.from !== "admin" ? "the catalogue is not from the Admin API"
    : !cat.templates ? "the catalogue was kept from before it read templates" : null;
  for (const { template, path } of mapped) {
    const kind = template.split(".")[0], suffix = template.slice(kind.length + 1);
    const drawn = templateOfPath(path);
    if (/[?&]view=/.test(path)) {
      if (drawn !== template) return `${path} opens templates/${drawn}, not templates/${template} (design/template-pages.json)`;
      continue;
    }
    if (UNASSIGNED.test(kind)) {
      if (drawn === template) continue;
      return `${path} is drawn with templates/${drawn || "an unknown template"}, not templates/${template}: name ${path.split("?")[0]}?view=${suffix || kind} instead (design/template-pages.json)`;
    }
    if (!CATALOGUED[kind]) return `the catalogue does not know which template ${plural[kind] || `${kind} entries`} use, so ${path} cannot be proven to use templates/${template} (design/template-pages.json)`;
    const pathKind = drawn ? drawn.split(".")[0] : null;
    if (pathKind !== kind) return `${path} is ${pathKind ? `a ${pathKind}` : "not a known kind of"} page, so templates/${template} never draws it (design/template-pages.json)`;
    if (unread) return `design/template-pages.json cannot be checked: ${unread}, so it is not known that ${path} uses templates/${template}. Run: ${AUTH_COMMAND(store)}`;
    const table = cat.templates[kind];
    if (!table) return `the catalogue could not read which template ${kind}s use (the store auth needs read_content: ${AUTH_COMMAND(store)}), so ${path} cannot be proven to use templates/${template}`;
    const handle = decodeURIComponent(path.match(CATALOGUED[kind])[1]);
    if (!(handle in table)) return `${path} is not in the catalogue (unpublished, renamed or past its cap), so it cannot be proven to use templates/${template}`;
    if (table[handle] !== suffix) return `${path} uses templates/${table[handle] ? `${kind}.${table[handle]}` : kind}, not templates/${template} (design/template-pages.json)`;
  }
  return null;
}

/** Template files in any of dirs (live, the preview) that root lacks: the map is drawn from root alone. */
export function templatesOnlyIn(root, dirs) {
  const listed = (dir) => DIRS.filter((d) => d.startsWith("templates")).flatMap((d) => (existsSync(join(dir, d)) ? readdirSync(join(dir, d)).filter((f) => statSync(join(dir, d, f)).isFile()).map((f) => `${d}/${f}`) : []));
  const have = new Set(listed(root));
  return [...new Set(dirs.flatMap(listed))].filter((f) => !have.has(f)).sort();
}

/** Editor-owned files (template, settings, section group JSON) whose copy in any of dirs differs from live's. */
export function editorDiffers(liveDir, dirs, files) {
  const same = (a, b) => hashFile(a) === hashFile(b); // line endings are not a difference
  return [...new Set(files)].sort().filter((f) => existsSync(join(liveDir, f)) && dirs.some((d) => existsSync(join(d, f)) && !same(join(d, f), join(liveDir, f))));
}

/**
 * The scoped plan for the changes against live (the shape small-change.mjs reads). editorDiff: the
 * editor-owned files that differ from live (editorDiffers). elsewhere: templates live or the preview has and the repo
 * lacks (templatesOnlyIn).
 * @returns {{ full: true, why: string } | { full: false, templates: string[], pages: { all: string[], seo: string[], one: string[] }, dataOnly: string[], walks: { journeys: boolean, forms: boolean, speed: boolean } }}
 */
export function scopeChange({ root, changes, editorDiff = [], elsewhere = [], graph = themeGraph(root), lists = readPageLists(root) }) {
  const full = (why) => ({ full: true, why });
  if (elsewhere.length) return full(`${elsewhere[0]} is on live or the preview but not in the repo${elsewhere.length > 1 ? ` (and ${elsewhere.length - 1} more)` : ""}, so the pages each template draws are not known: run a Live Sync`);
  if (editorDiff.length) return full(`${editorDiff[0]} differs from live${editorDiff.length > 1 ? ` (and ${editorDiff.length - 1} more editor file(s))` : ""}: template and settings JSON can change any page`);
  if (!changes.length) return full("nothing differs from live, so there is nothing to scope");
  const from = new Map(), dataOnly = [], text = [];
  let speed = false;
  for (const c of changes) {
    const shared = sharedPath(c.path);
    if (shared) return full(shared);
    if (c.error) return full(`${c.path} could not be compared with live (${c.error})`);
    const data = DATA_ONLY.test(c.path);
    const r = reach(graph, c.path);
    if (r.shared) return full(r.shared);
    if (!r.templates.length) {
      if (data) { dataOnly.push(c.path); continue; }
      return full(c.path.startsWith("assets/") ? `${c.path} is not loaded by name from any section, snippet, block or template, so the pages that show it are not known` : `${c.path} is not rendered by any template, so the pages that show it are not known`);
    }
    for (const t of r.templates) if (!from.has(t)) from.set(t, c.path);
    if (c.path.startsWith("assets/") && !data) speed = true;
    if (/\.liquid$/.test(c.path) && INLINE_CODE.test(graph.text(c.path) || "")) speed = true;
    text.push(c.path, ...(data ? [] : changedText(root, c)));
  }
  const kinds = [...new Set([...from.keys()].map((t) => t.split(".")[0]))].sort();
  if (kinds.length > MAX_TEMPLATE_KINDS) return full(`the change reaches ${kinds.length} kinds of template (${kinds.join(", ")}), more than ${MAX_TEMPLATE_KINDS}, so it is shared`);
  const pages = { all: [], seo: [], one: [] }, mapped = [];
  for (const t of [...from.keys()].sort()) {
    if (DATA_VIEW.test(t)) return full(`${from.get(t)} is on templates/${t}, a view a script or app fetches, not a page the walks can open`);
    const tp = templatePages(t, { ...lists, alternates: alternatesOf(graph.templates, t) });
    if (tp.alternates) return full(`${from.get(t)} is on templates/${t}, which has alternate templates (${tp.alternates.join(", ")}), so a page of that kind in the lists may use one of those: name a page that uses ${t} in design/template-pages.json`);
    if (!tp.all.length) return full(`${from.get(t)} is on templates/${t}, and no page in design/seo-pages.json or design/state-pages.json uses it: add one to design/template-pages.json`);
    pages.all.push(...tp.all); pages.seo.push(...tp.seo); pages.one.push(tp.one);
    if (tp.listed) mapped.push(...tp.all.map((path) => ({ template: t, path })));
  }
  for (const k of Object.keys(pages)) pages[k] = [...new Set(pages[k])];
  const lines = text.join("\n");
  return {
    full: false, templates: [...from.keys()].sort(), pages, dataOnly, mapped,
    walks: {
      journeys: MONEY.test(lines) || JOURNEY.test(lines) || [...from.keys()].some((t) => SHOPPING.has(t.split(".")[0])),
      forms: FORM.test(lines),
      speed: speed || MEDIA.test(lines),
    },
  };
}

/** The walks a scoped deploy runs, each limited to its pages by the walk's own filter. */
export function scopedWalks(plan, { previewUrl, liveUrl, prelaunch = false, runs = "3" }) {
  const { all, seo, one } = plan.pages;
  if (!all.length) return [];
  const PREVIEW_URL = previewUrl, LIVE_URL = liveUrl, list = (a) => a.join(",");
  return [
    ...(plan.walks.forms ? [["forms", "scripts/qa/forms-walk.mjs", { PREVIEW_URL, LIVE_URL, FORMS_PAGES: list(all) }]] : []),
    ...(seo.length ? [["SEO", "scripts/qa/seo-walk.mjs", { PREVIEW_URL, SEO_PAGES: list(seo) }]] : []),
    ["accessibility", "scripts/qa/a11y-walk.mjs", { PREVIEW_URL, A11Y_PAGES: list(all) }],
    ["widths", "scripts/qa/widths-walk.mjs", { PREVIEW_URL, WIDTH_PAGES: list(one) }],
    ["Safari, Firefox and phones", "scripts/qa/browsers-walk.mjs", { PREVIEW_URL, BROWSERS_PAGES: list(one) }],
    ["visual", "scripts/qa/visual-walk.mjs", { PREVIEW_URL, VISUAL_PAGES: list(all) }],
    ...(prelaunch ? [] : [
      ["live comparison", "scripts/qa/live-compare-walk.mjs", { PREVIEW_URL, LIVE_URL, LIVE_PAGES: list(all) }],
      ...(plan.walks.journeys ? [["journeys", "scripts/qa/journeys-walk.mjs", { PREVIEW_URL, LIVE_URL }]] : []),
    ]),
    ...(plan.walks.speed ? [["speed", "scripts/qa/speed-walk.mjs", { PREVIEW_URL, LIVE_URL, RUNS: runs, SPEED_PAGES: list(one) }]] : []),
  ];
}

/** Every walk and page a scoped deploy leaves out, for the QA pass and the approver. */
export function scopedNotRun(plan, { prelaunch = false, statesMissing = false } = {}) {
  const { all, seo, one } = plan.pages;
  const except = (a) => `on every page except ${a.join(", ")}`;
  const out = ["carry-over (the scoped lane is for changes to a running theme, not a rebuild)"];
  if (!all.length) out.push("SEO, accessibility, widths, Safari, Firefox and phones, visual and live comparison (no page shows the change)");
  else {
    out.push(prelaunch ? `accessibility and visual ${except(all)}` : `accessibility, visual and live comparison ${except(all)}`);
    out.push(`widths and Safari, Firefox and phones ${except(one)}`);
    out.push(seo.length ? `SEO ${except(seo)}` : "SEO (none of these pages is in design/seo-pages.json)");
    if (prelaunch) out.push("live comparison (the live address still serves the old site)");
  }
  if (!plan.walks.journeys || !all.length) out.push("journeys (no product form, variant, cart, search or menu change)");
  else if (prelaunch) out.push("journeys (the live address still serves the old site)");
  if (!plan.walks.forms || !all.length) out.push("forms (no form changed)");
  out.push(plan.walks.speed && all.length ? `speed ${except(one)}` : "speed (no image, video, CSS or JS change on these pages)");
  if (statesMissing) out.push("sold-out, sale and other state pages (design/state-pages.json is missing, incomplete or over 30 days old: npm run pages)");
  if (plan.dataOnly.length) out.push(dataOnlyLine(plan));
  return out;
}

const dataOnlyLine = (plan) => `data only, check the data: ${plan.dataOnly.join(", ")} (no theme file names ${plan.dataOnly.length > 1 ? "them" : "it"}, so no page walk opened ${plan.dataOnly.length > 1 ? "them" : "it"})`;

/** What the deploy output says about the scoped run beyond what was left out. */
export function scopedNotes(plan) {
  const out = [];
  if (plan.walks.forms && plan.pages.all.length) out.push("forms reads the homepage and every page in the live sitemap, not only the pages above, so it takes as long as in a full run");
  if (plan.dataOnly.length) out.push(dataOnlyLine(plan));
  return out;
}
