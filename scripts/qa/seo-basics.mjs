// Guard: the SEO basics a Horizon build gets wrong out of the box.
//
// Exists because a client SEO audit (30 Sep 2026) found, on the rebuild: two H1s on the homepage
// (Horizon's hidden shop-name H1 plus the hero), an Organization "url" that pointed at whichever
// page it was rendered on, indexable search result pages, and no meta description on any page
// whose merchant left the field blank. It checks only what the code decides on its own; what
// content and settings decide is checked on the rendered pages by seo-walk.mjs (`npm run seo`).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

// An Organization, OnlineStore or WebSite url built from the current page names whichever page it is
// printed on. Every ld+json block in the theme is read, not only Horizon's header: one theme
// (30 Nov 2026) printed its Organization from a snippet as `shop.url | append: page.url`, this guard
// passed, and the SEO walk failed "Organization url is not the homepage" on every page. A block
// inside an {% if %} or {% elsif %} on the homepage only is left alone (page.url is the home
// there), and so is one inside {% comment %}. A condition with "or" can let other pages in.
const SITE_TYPES = /^"?(Organization|OnlineStore|WebSite)"?$/;
const CURRENT_PAGE = /\b(page\.url|request\.path|canonical_url)\b/;
const HOME_ONLY = /\b(request\.page_type|template(\.name)?)\s*==\s*['"]index['"]/;
const STRING = /"(?:[^"\\]|\\.)*"/y;

const COMMENT = /\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g;
const isHome = (condition) => HOME_ONLY.test(condition) && !/\bor\b/.test(condition);

function homeOnly(text, at) {
  const open = [];
  for (const m of text.slice(0, at).matchAll(/\{%-?\s*(if|unless|case|elsif|else|endif|endunless|endcase)\b([\s\S]*?)%\}/g)) {
    if (m[1].startsWith("end")) open.pop();
    else if (m[1] === "elsif") open[open.length - 1] = isHome(m[2]);
    else if (m[1] === "else") open[open.length - 1] = false;
    else open.push(m[1] === "if" && isHome(m[2]));
  }
  return open.includes(true);
}

// Each JSON object in a block, at any depth, with its @type and the values of its own "url" keys.
// Liquid in the block is set aside first, so its braces and quotes are never read as JSON.
function ldObjects(block) {
  const tags = [];
  const json = block.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, (t) => `\u0000${tags.push(t) - 1}\u0001`);
  const restore = (s) => s.replace(/\u0000(\d+)\u0001/g, (_, n) => tags[n]);
  const valueAt = (i) => (json.slice(i).match(/^\s*("(?:[^"\\]|\\.)*"|\[[^\]]*\]|[^,}\n]*)/) || [, ""])[1].trim();
  const objects = [], stack = [];
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === "{") stack.push({ type: "", urls: [] });
    else if (c === "}") { const o = stack.pop(); if (o) objects.push(o); }
    else if (c === '"') {
      STRING.lastIndex = i;
      const str = STRING.exec(json)?.[0] ?? '"';
      i += str.length - 1;
      const colon = json.slice(i + 1).match(/^\s*:/);
      if (!colon || !stack.length) continue;
      const value = restore(valueAt(i + 1 + colon[0].length));
      if (str === '"@type"') stack[stack.length - 1].type = value;
      if (str === '"url"') stack[stack.length - 1].urls.push(value);
    }
  }
  return objects;
}

function currentPageSiteUrls() {
  const out = [];
  for (const dir of ["layout", "sections", "snippets", "blocks"]) {
    let files = [];
    try { files = readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".liquid")); } catch { continue; }
    for (const f of files) {
      const text = read(`${dir}/${f}`).replace(COMMENT, (c) => c.replace(/[^\n]/g, " "));
      for (const m of text.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
        if (homeOnly(text, m.index)) continue;
        for (const o of ldObjects(m[1])) {
          const type = (o.type.replace(/[[\]"\s]/g, "").split(",").find((t) => SITE_TYPES.test(t)) || "");
          if (type && o.urls.some((u) => CURRENT_PAGE.test(u))) out.push(`${dir}/${f}: ${type} url must be the shop's home (shop.url), not the current page`);
        }
      }
    }
  }
  return out;
}

// Whether Liquid prints page_title: {{ page_title }}, or {{ x }} after `assign x = page_title`.
// A page_title only tested in a condition prints nothing.
function printsPageTitle(body) {
  const names = ["page_title"];
  for (const a of body.matchAll(/\bassign\s+(\w+)\s*=\s*(\w+)/g)) if (names.includes(a[2])) names.push(a[1]);
  return new RegExp(`\\{\\{-?[^}]*\\b(${names.join("|")})\\b`).test(body);
}

// <title> prints page_title itself, or a variable whose last capture or assign before the title
// prints it: {% capture seo_title %}...{{ page_title }}...{% endcapture %} <title>{{ seo_title }}</title>.
function titleRendersPageTitle(text) {
  if (/<title>[\s\S]*?page_title[\s\S]*?<\/title>/.test(text)) return true;
  const title = text.match(/<title>\s*\{\{-?\s*(\w+)\s*(?:\|[^}]*)?-?\}\}\s*<\/title>/);
  if (!title) return false;
  const v = title[1];
  const writes = new RegExp(`\\{%-?\\s*capture\\s+${v}\\s*-?%\\}([\\s\\S]*?)\\{%-?\\s*endcapture\\s*-?%\\}|\\bassign\\s+${v}\\s*=\\s*([^%\\n]*)`, "g");
  const last = [...text.slice(0, title.index).matchAll(writes)].at(-1);
  if (!last) return false;
  return last[2] !== undefined ? /^page_title\b/.test(last[2]) : printsPageTitle(last[1]);
}

// Whether a branch prints a description meta whose content is not empty and not only
// page_description again (blank in the branch that falls back).
function printsOwnDescription(branch) {
  for (const tag of branch.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    if (!/\bname\s*=\s*["']description["']/i.test(tag[0])) continue;
    const content = tag[0].match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i) || [];
    const own = (content[1] ?? content[2] ?? "").replace(/\{\{-?\s*page_description\b(?:(?!default)[^}])*\}\}/g, "");
    if (own.trim()) return true;
  }
  return false;
}

// A fallback written as the else of `{% if page_description %}` (Broadcast): the else that closes
// that if, not one of an if, unless, case or for nested inside it, has to print a description.
function descriptionInElse(text) {
  for (const open of text.matchAll(/\{%-?\s*if\s+page_description(\s*!=\s*blank)?\s*-?%\}/g)) {
    let depth = 0, elseAt = -1;
    const tags = /\{%-?\s*(if|unless|case|for|tablerow|elsif|else|endif|endunless|endcase|endfor|endtablerow)\b[\s\S]*?%\}/g;
    tags.lastIndex = open.index + open[0].length;
    for (let m; (m = tags.exec(text));) {
      if (["if", "unless", "case", "for", "tablerow"].includes(m[1])) depth++;
      else if (m[1].startsWith("end") && depth) depth--;
      else if (m[1].startsWith("end")) { if (elseAt >= 0 && printsOwnDescription(text.slice(elseAt, m.index))) return true; break; }
      else if (m[1] === "else" && !depth) elseAt = m.index;
    }
  }
  return false;
}

const problems = [];
// Not every theme has sections/header.liquid (one older theme, 27 Nov 2026, crashed the guard with
// ENOENT on every run). A header group's sections are checked below with the other groups.
const hasHeader = existsSync(join(ROOT, "sections/header.liquid"));
const header = hasHeader ? read("sections/header.liquid") : "";
if (!hasHeader && !existsSync(join(ROOT, "sections/header-group.json"))) console.log("  not checked: no sections/header.liquid or sections/header-group.json, so the header's hidden H1 was not looked for");
// Horizon keeps the head tags in snippets/meta-tags; Broadcast in snippets/head, rendered from the
// layout (a clean Broadcast theme failed five points here, 2 Dec 2026); older themes in the layout.
// Problems name snippets/meta-tags.liquid unless snippets/head.liquid was read. A baseline written
// before then names snippets/meta-tags.liquid for the same problem, and still matches (OLD_LABEL).
const legacy = !existsSync(join(ROOT, "snippets/meta-tags.liquid"));
const layout = read("layout/theme.liquid");
const layoutCode = layout.replace(COMMENT, "").replace(/\{%-?\s*#[\s\S]*?%\}/g, "");
const headSnippet = legacy && existsSync(join(ROOT, "snippets/head.liquid")) && /\{%-?\s*(render|include)\s+['"]head['"]/.test(layoutCode);
const meta = !legacy ? read("snippets/meta-tags.liquid") : headSnippet ? read("snippets/head.liquid") + "\n" + layout : layout;
const metaFile = headSnippet ? "snippets/head.liquid" : "snippets/meta-tags.liquid";
if (/<h1 class="visually-hidden">/.test(header)) problems.push("sections/header.liquid: a hidden H1 makes a second H1 on the homepage; the hero carries the H1");
for (const p of currentPageSiteUrls()) problems.push(p);
if (!/page_type == 'search'[\s\S]{0,120}noindex/.test(meta)) problems.push(`${metaFile}: search result pages need <meta name="robots" content="noindex, follow">`);
if (!/if page_description == blank/.test(meta) && !descriptionInElse(meta)) problems.push(`${metaFile}: pages with no description of their own need a fallback description`);

// Section groups render on every page, so an H1 in one is a second H1 on every page that has its own.
const json = (p) => JSON.parse(read(p).replace(/\/\*[\s\S]*?\*\//g, ""));
const sectionTypes = (p) => [...new Set(Object.values(json(p).sections || {}).map((s) => s.type))];
const hasH1 = (type) => existsSync(join(ROOT, `sections/${type}.liquid`)) && /<h1[\s>]/i.test(read(`sections/${type}.liquid`));
for (const group of ["sections/header-group.json", "sections/footer-group.json"].filter((g) => existsSync(join(ROOT, g)))) {
  for (const t of sectionTypes(group).filter(hasH1)) problems.push(`sections/${t}.liquid: renders an <h1> from ${group}, so every page gets a second H1`);
}
// The homepage's H1 belongs to one section; two sections that each hard-code an <h1> is that audit's bug again.
if (existsSync(join(ROOT, "templates/index.json"))) {
  const h1s = sectionTypes("templates/index.json").filter(hasH1);
  if (h1s.length > 1) problems.push(`templates/index.json: ${h1s.length} sections hard-code an <h1> (${h1s.join(", ")}); the homepage gets one`);
}
// The tags every page needs come from these two files; a rebuild that drops one loses it site-wide.
if (!titleRendersPageTitle(meta)) problems.push(`${metaFile}: <title> must render page_title`);
if (!/rel="canonical"[\s\S]{0,40}canonical_url/.test(meta)) problems.push(`${metaFile}: <link rel="canonical"> must render canonical_url`);
if (!/name="description"/.test(meta)) problems.push(`${metaFile}: no <meta name="description">`);
if (!legacy && !/render 'meta-tags'|render "meta-tags"/.test(layout)) problems.push("layout/theme.liquid: does not render snippets/meta-tags");
if (!/<html[^>]*\slang="\{\{/.test(layout)) problems.push("layout/theme.liquid: <html> needs lang=\"{{ request.locale.iso_code }}\"");
// A new theme starts with no favicon: the old theme's lives in its own settings, not the store's, so a
// rebuild shipped with a blank browser tab icon (one build, 28 Oct 2026). The tag has to be in the head,
// and the setting has to be filled.
if (!/rel="(shortcut )?icon"/.test(layout) && !/rel="(shortcut )?icon"/.test(meta)) problems.push("layout/theme.liquid: no <link rel=\"icon\">, so the browser tab shows a blank icon");
if (existsSync(join(ROOT, "config/settings_data.json"))) {
  const sd = json("config/settings_data.json");
  const cur = typeof sd.current === "string" ? sd.presets?.[sd.current] : sd.current;
  if (!cur?.favicon) problems.push("config/settings_data.json: no favicon set; copy the live theme's (Theme settings > Logo and favicon), as a new theme starts without one");
}
// Baseline: problems the theme already had when the kit arrived may stay until fixed; new ones fail.
const BASE = join(dirname(fileURLToPath(import.meta.url)), "seo-basics-baseline.json");
const known = existsSync(BASE) ? JSON.parse(readFileSync(BASE, "utf8")) : [];
if (process.argv.includes("--write-baseline")) { (await import("node:fs")).writeFileSync(BASE, JSON.stringify(problems, null, 2) + "\n"); }
const OLD_LABEL = (p) => p.replace(/^snippets\/head\.liquid: /, "snippets/meta-tags.liquid: ");
const isKnown = (p) => known.includes(p) || known.includes(OLD_LABEL(p));
const fresh = problems.filter((p) => !isKnown(p));
for (const p of problems.filter(isKnown)) console.log("  known (in baseline): " + p);
if (fresh.length) { for (const p of fresh) console.log("  " + p); process.exit(1); }
