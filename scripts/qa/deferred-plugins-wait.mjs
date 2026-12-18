// Guard: jQuery plugins load with `defer`, so inline scripts must wait for them.
//
// Exists because on 1 Oct 2026 an older theme's plugins (slick, bootstrap, js.cookie, nice-select,
// equalheights, shopify_common) moved from blocking <head> scripts to deferred ones for speed. A deferred
// script runs after parsing, so an inline <script> that calls a plugin at the top level (the safety
// page's carousel, the customer address form) throws before the plugin exists. Any inline script that
// uses one must wait: $(function), $(document).ready, DOMContentLoaded or window load. Calls made only
// from event handlers inside such a wrapper are fine, which is why the check is per script block.
//
// Each plugin is checked only when the layout defers its own script tag (17 Dec 2026: a theme deferred
// bootstrap and shopify_common with slick synchronous, and the guard, which only looked at slick, said
// nothing). A plugin deferred inside a Liquid condition counts as deferred when nothing loads it in
// order, since every page that has it then has it late. When something else loads it in order too (a
// synchronous tag in the {% else %}), the guard cannot tell which pages get which, so the unwaited calls
// are printed as a WARN instead.
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMMENTS = /\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g;
const layout = readFileSync(join(ROOT, "layout/theme.liquid"), "utf8").replace(COMMENTS, "");
const PLUGINS = [
  { name: "slick", file: /slick(\.min)?\.js/, calls: /\.slick\(/ },
  { name: "bootstrap", file: /bootstrap(\.bundle)?(\.min)?\.js/, calls: /\.(modal|collapse|tooltip|popover|dropdown|tab|carousel|scrollspy|toast)\(/ },
  { name: "nice-select", file: /nice-?select(\.min)?\.js/i, calls: /\.niceSelect\(/ },
  { name: "equalheights", file: /equal-?heights(\.min)?\.js/i, calls: /\.equalHeights\(/ },
  { name: "js.cookie", file: /(^|[\/'"])(js[.-])?cookie(\.min)?\.js/i, calls: /Cookies\.(get|set|remove)\(/ },
  { name: "shopify_common", file: /shopify_common(\.min)?\.js/, calls: /Shopify\.(CountryProvinceSelector|postLink|setSelectorByValue)\b/ },
];

function conditionDepth(text) {
  let depth = 0;
  for (const m of text.matchAll(/\{%-?\s*(end)?(if|unless|case)\b/g)) depth += m[1] ? -1 : 1;
  return Math.max(depth, 0);
}

const sources = [];
for (const dir of ["sections", "snippets", "templates", "templates/customers", "layout"]) {
  let files = [];
  try { files = readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".liquid")); } catch { continue; }
  for (const f of files) {
    if (/^(pagefly|judgeme|buddha|gts|livechat)/.test(f)) continue; // app-managed
    sources.push({ at: `${dir}/${f}`, src: readFileSync(join(ROOT, dir, f), "utf8").replace(COMMENTS, "") });
  }
}

const deferred = new Set();
const gated = new Set();
const loadedInOrder = new Set();
for (const m of layout.matchAll(/<script\b([^>]*)>/g)) {
  const attrs = m[1];
  const src = (attrs.match(/(?:^|\s)src\s*=\s*("[^"]*"|'[^']*'|\S+)/) || [])[1];
  if (!src || !/(^|\s)defer(\s*=|\s|$)/.test(attrs)) continue;
  const plugin = PLUGINS.find((p) => p.file.test(src));
  if (!plugin) continue;
  (conditionDepth(layout.slice(0, m.index)) ? gated : deferred).add(plugin);
}
for (const { at, src } of sources) {
  if (at.startsWith("layout/") && at !== "layout/theme.liquid") continue;
  for (const m of src.matchAll(/<script\b([^>]*)>/g)) {
    const url = (m[1].match(/(?:^|\s)src\s*=\s*("[^"]*"|'[^']*'|\S+)/) || [])[1];
    if (!url || /(^|\s)(defer|async)(\s*=|\s|$)|type\s*=\s*["']?module/.test(m[1])) continue;
    for (const p of PLUGINS) if (p.file.test(url)) loadedInOrder.add(p);
  }
  for (const m of src.matchAll(/\{\{-?([^}]*\|\s*script_tag\b[^}]*)\}\}/g)) {
    for (const p of PLUGINS) if (p.file.test(m[1])) loadedInOrder.add(p);
  }
}
for (const p of gated) if (deferred.has(p) || !loadedInOrder.has(p)) { deferred.add(p); gated.delete(p); }
if (!deferred.size && !gated.size) process.exit(0); // no plugin deferred: nothing to check
const WAITS = /\$\(\s*function|\$\(\s*document\s*\)\.ready|jQuery\(\s*function|DOMContentLoaded|addEventListener\(\s*['"]load['"]|\$\(\s*window\s*\)\.on\(\s*['"]load/;
const problems = [];
const warnings = new Map([...gated].map((p) => [p, []]));
for (const { at, src } of sources) {
  for (const m of src.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    const body = m[1];
    // A block whose plugin calls all sit in handlers says so with a `deferred-plugins: handlers only` comment.
    if (WAITS.test(body) || /deferred-plugins: handlers only/.test(body)) continue;
    const line = src.slice(0, m.index).split("\n").length;
    for (const p of deferred) {
      if (p.calls.test(body)) problems.push(`${at}:${line}: inline script calls ${p.name}, which the layout defers, without waiting for DOMContentLoaded`);
    }
    for (const p of gated) if (p.calls.test(body)) warnings.get(p).push(`${at}:${line}`);
  }
}
const warningLines = [...warnings].filter(([, at]) => at.length).map(([p, at]) =>
  `WARN ${p.name} is deferred inside a Liquid condition in layout/theme.liquid and loaded in order elsewhere, so these unwaited calls are not checked; make sure none renders on a page that condition matches: ${at.join(", ")}`);
if (problems.length) {
  for (const p of problems) console.log("  " + p);
  for (const w of warningLines) console.error("  " + w);
  process.exit(1);
}
for (const w of warningLines) console.log("  " + w);
