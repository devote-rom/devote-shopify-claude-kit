// The check ledger (scripts/check-ledger.mjs): a walk skips a page only when nothing that page depends
// on changed since the walk last passed on it, and says so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  LEDGER_FILE, MAX_AGE_DAYS, dependencyMap, openLedger, planPages, readLedger, recordPages, skippedLines, themeView, walkHash, writeLedger,
} from "../scripts/check-ledger.mjs";
import { bypassesChecks, writesCheckRecord } from "../scripts/qa/ship-gate.mjs";
import { qaPassVerdict } from "../scripts/qa-pass.mjs";

const THEME = {
  "layout/theme.liquid": "<html>{% sections 'header-group' %}{{ 'theme.css' | asset_url | stylesheet_tag }}{% render 'meta' %}{{ content_for_layout }}</html>",
  "sections/header-group.json": '{"type":"header","name":"Header","sections":{"h":{"type":"header"}},"order":["h"]}',
  "sections/header.liquid": "{% render 'logo' %}<button>{{ 'general.close' | t }}</button>",
  "snippets/logo.liquid": "<img src=\"{{ 'logo.svg' | asset_url }}\">",
  "snippets/meta.liquid": "<title>{{ page_title }}</title>",
  "snippets/unused.liquid": "<p>nothing renders this</p>",
  "assets/theme.css": "body{background:url(paper.png)}",
  "assets/paper.png": "PNG",
  "assets/logo.svg": "<svg/>",
  "config/settings_schema.json": "[]",
  "config/settings_data.json": '{"current":{}}',
  "templates/index.json": '{"sections":{"a":{"type":"hero"}},"order":["a"]}',
  "sections/hero.liquid": "<div>{{ 'hero.css' | asset_url | stylesheet_tag }}</div>",
  "assets/hero.css": ".hero{}",
  "templates/product.json": '{"sections":{"m":{"type":"main-product","blocks":{"b":{"type":"buy"}}}},"order":["m"]}',
  "sections/main-product.liquid": "{% render 'price' %}{% content_for 'blocks' %}<script src=\"{{ 'product.js' | asset_url }}\"></script>",
  "blocks/buy.liquid": "<button>{{ 'products.buy' | t }}</button>",
  "snippets/price.liquid": "{% render 'money' %}<span>{{ 'products.sale' | t }}</span>",
  "snippets/money.liquid": "<span></span>",
  "assets/product.js": "import('./product-media.js');",
  "assets/product-media.js": "export {};",
  "templates/page.json": '{"sections":{"p":{"type":"main-page"}},"order":["p"]}',
  "templates/page.contact.json": '{"sections":{"c":{"type":"contact-form"}},"order":["c"]}',
  "sections/main-page.liquid": "<div>{{ page.content }}</div>",
  "sections/contact-form.liquid": "{% form 'contact' %}{% endform %}",
  "locales/en.default.json": '{\n  "general": { "close": "Close" },\n  "products": { "buy": "Buy" }\n}\n',
};
const PAGES = ["/", "/products/tee"];
const DAY = 86400000;
const NOW = Date.parse("2026-12-10T09:00:00Z");

function put(root, files) {
  for (const [f, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(root, f), { force: true }); continue; }
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), body);
  }
}
function inTheme(fn, files = THEME) {
  const root = mkdtempSync(join(tmpdir(), "ledger-"));
  try { put(root, files); return fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}
const mapOf = (root) => dependencyMap(themeView([{ dir: root }]));
const opts = (root, extra = {}) => ({ walk: "a11y-walk", label: "accessibility", pages: PAGES, walkHash: "w1", store: "acme.myshopify.com", theme: "123", root, now: NOW, ...extra });
const pass = (root, data = {}, extra = {}) => recordPages(data, { ...opts(root, extra), preview: mapOf(root), at: new Date(NOW - DAY).toISOString() });
const plan = (root, data, extra = {}) => planPages({ ...opts(root, extra), data, preview: mapOf(root) });

test("a page depends on its template, the sections it lists, the snippets and blocks they render, and the assets they load", () => inTheme((root) => {
  const map = mapOf(root);
  const product = Object.keys(map.page("/products/tee").own);
  for (const f of ["templates/product.json", "sections/main-product.liquid", "blocks/buy.liquid", "snippets/price.liquid", "snippets/money.liquid", "assets/product.js", "assets/product-media.js"]) assert.ok(product.includes(f), `${f} in ${product}`);
  for (const f of ["sections/hero.liquid", "assets/hero.css", "layout/theme.liquid"]) assert.ok(!product.includes(f), `${f} not in ${product}`);
  assert.deepEqual(Object.keys(map.page("/").own).sort(), ["assets/hero.css", "sections/hero.liquid", "templates/index.json"]);
}));

test("layout, section groups, settings, what they load and files no template reaches are shared", () => inTheme((root) => {
  const shared = Object.keys(mapOf(root).shared);
  for (const f of ["layout/theme.liquid", "sections/header-group.json", "sections/header.liquid", "snippets/logo.liquid", "snippets/meta.liquid", "assets/theme.css", "assets/paper.png", "assets/logo.svg", "config/settings_schema.json", "config/settings_data.json", "snippets/unused.liquid"]) assert.ok(shared.includes(f), `${f} shared`);
  for (const f of ["sections/hero.liquid", "sections/contact-form.liquid", "templates/page.contact.json", "locales/en.default.json"]) assert.ok(!shared.includes(f), `${f} not shared`);
}));

test("a page of a kind with alternate templates depends on all of them; ?view= picks one", () => inTheme((root) => {
  const map = mapOf(root);
  const page = Object.keys(map.page("/pages/about").own);
  assert.ok(page.includes("sections/main-page.liquid") && page.includes("sections/contact-form.liquid"), page.join(", "));
  const view = Object.keys(map.page("/pages/about?view=contact").own);
  assert.deepEqual(view.sort(), ["sections/contact-form.liquid", "templates/page.contact.json"]);
  assert.ok(Object.keys(map.page("/products/tee?view=nope").own).includes("templates/product.json"));
}));

test("a page no template can be found for depends on everything", () => inTheme((root) => {
  const map = mapOf(root);
  for (const p of ["/apps/wholesale", "/cart"]) {
    const s = map.page(p);
    assert.equal(s.everything, true, p);
    assert.ok(Object.keys(s.own).includes("sections/hero.liquid") && Object.keys(s.own).includes("sections/main-product.liquid"), p);
  }
}));

test("a render whose name is a variable reaches every snippet", () => inTheme((root) => {
  put(root, { "sections/hero.liquid": "{% render block.settings.snippet %}" });
  const own = Object.keys(mapOf(root).page("/").own);
  assert.ok(own.includes("snippets/money.liquid") && own.includes("snippets/price.liquid"), own.join(", "));
}));

test("a missing ledger means every page runs", () => inTheme((root) => {
  const r = plan(root, readLedger(root).data);
  assert.deepEqual(r.run, PAGES);
  assert.deepEqual(r.skipped, []);
  assert.match(r.why.get("/"), /no pass on record/);
}));

test("an unchanged page is skipped and reported as skipped; a changed one runs", () => inTheme((root) => {
  const data = pass(root);
  put(root, { "sections/hero.liquid": "<div class=\"hero hero--tall\">{{ 'hero.css' | asset_url | stylesheet_tag }}</div>" });
  const r = plan(root, data);
  assert.deepEqual(r.run, ["/"]);
  assert.match(r.why.get("/"), /sections\/hero\.liquid changed/);
  assert.deepEqual(r.skipped, [{ walk: "accessibility", page: "/products/tee", at: new Date(NOW - DAY).toISOString(), theme: "123" }]);
  assert.match(skippedLines(r.skipped).join("\n"), /\/products\/tee\s+SKIPPED \(unchanged since accessibility pass on 2026-12-09, theme 123\)/);
}));

test("a change to a shared file rechecks every page", () => inTheme((root) => {
  for (const change of [{ "layout/theme.liquid": "<html>{{ content_for_layout }}</html>" }, { "snippets/unused.liquid": "<p>changed</p>" }, { "assets/paper.png": "PNG2" }, { "config/settings_data.json": '{"current":{"x":1}}' }]) {
    const data = pass(root);
    put(root, change);
    const r = plan(root, data);
    assert.deepEqual(r.run, PAGES, Object.keys(change)[0]);
    assert.match(r.why.get("/products/tee"), new RegExp(`${Object.keys(change)[0].replace(/[./]/g, "\\$&")}.*every page`));
    put(root, { [Object.keys(change)[0]]: THEME[Object.keys(change)[0]] });
  }
}));

test("line endings are not a change", () => {
  const lf = Object.fromEntries(Object.entries(THEME).map(([f, s]) => [f, s.replace(/></g, ">\n<")]));
  inTheme((root) => {
    const data = pass(root);
    put(root, Object.fromEntries(Object.entries(lf).map(([f, s]) => [f, s.replace(/\n/g, "\r\n")])));
    assert.deepEqual(plan(root, data).run, []);
  }, lf);
});

test("a locale change that only adds keys rechecks only the pages that print them", () => inTheme((root) => {
  const data = pass(root);
  put(root, { "locales/en.default.json": '{\n  "general": { "close": "Close" },\n  "products": { "buy": "Buy", "sale": "Sale" }\n}\n' });
  let r = plan(root, data);
  assert.deepEqual(r.run, ["/products/tee"]);
  assert.match(r.why.get("/products/tee"), /products\.sale/);
  put(root, { "locales/en.default.json": '{\n  "general": { "close": "Close" },\n  "products": { "buy": "Buy" },\n  "cart": { "note": "Note" }\n}\n' });
  assert.deepEqual(plan(root, data).run, []);
  put(root, { "locales/fr.json": '{ "products": { "sale": "Solde" } }' });
  assert.deepEqual(plan(root, data).run, ["/products/tee"]);
}));

test("a locale change to an existing value, or one this computer cannot compare, rechecks every page", () => inTheme((root) => {
  const data = pass(root);
  put(root, { "locales/en.default.json": '{\n  "general": { "close": "Shut" },\n  "products": { "buy": "Buy" }\n}\n' });
  const r = plan(root, data);
  assert.deepEqual(r.run, PAGES);
  assert.match(r.why.get("/"), /general\.close/);
  put(root, { "locales/en.default.json": THEME["locales/en.default.json"].replace("}\n}", ', "sale": "Sale" }\n}') });
  rmSync(join(root, "parity"), { recursive: true, force: true });
  assert.deepEqual(plan(root, data).run, PAGES);
}));

test("a page that builds a text key from a variable rechecks on any added key", () => inTheme((root) => {
  const variants = [
    ["<div>{{ block.settings.key | t }}</div>", ["/"]],
    ["<div>{{ 'products.' | append: block.settings.key | t }}</div>", ["/"]],
    ["<div>{{ 'general.close' | strip_html | t | escape }}</div>", []],
    ["<script>var f=function(a,t){return a||t}</script>{{ 'general.close' | t }}", []],
  ];
  for (const [hero, run] of variants) {
    put(root, { "sections/hero.liquid": hero, "locales/en.default.json": THEME["locales/en.default.json"] });
    const data = pass(root);
    put(root, { "locales/en.default.json": THEME["locales/en.default.json"].replace("}\n}", ', "other": "Other" }\n}') });
    assert.deepEqual(plan(root, data).run, run, hero);
  }
}));

test("a plural form added under a key a page prints rechecks that page", () => inTheme((root) => {
  put(root, {
    "sections/hero.liquid": "<div>{{ 'cart.count' | t: count: 2 }}</div>",
    "locales/en.default.json": '{\n  "general": { "close": "Close" },\n  "cart": { "count": { "one": "1 item", "other": "{{ count }} items" } }\n}\n',
  });
  const data = pass(root);
  put(root, { "locales/en.default.json": '{\n  "general": { "close": "Close" },\n  "cart": { "count": { "one": "1 item", "few": "{{ count }} items", "other": "{{ count }} items" } }\n}\n' });
  assert.deepEqual(plan(root, data).run, ["/"]);
}));

test("a template or section a script can fetch from any page is shared", () => inTheme((root) => {
  put(root, {
    "templates/search.ajax.liquid": "{% layout none %}{% render 'result' %}",
    "snippets/result.liquid": "<li></li>",
    "templates/product.quick.liquid": "{%- layout none -%}<div></div>",
    "templates/product.classic.liquid": "<div>{% section 'main-product' %}</div>",
    "templates/product.wide.json": '{"sections":{"m":{"type":"main-product"}},"order":["m"]}',
    "templates/product.quickshop.json": '/* written by the editor */\n{"layout":"quickshop","sections":{"q":{"type":"quick-form"}},"order":["q"]}',
    "sections/quick-form.liquid": "<form></form>",
    "templates/product.paged.liquid": "{% layout 'theme' %}<div>{% section 'main-product' %}</div>",
    "templates/page.data.json": '{"layout":false,"sections":{"c":{"type":"contact-form"}},"order":["c"]}',
    "templates/collection.json": '{"sections":{"g":{"type":"grid"},"d":{"type":"cart-drawer"}},"order":["g","d"]}',
    "sections/grid.liquid": "<ul></ul>",
    "sections/cart-drawer.liquid": "<div></div>",
    "assets/cart.js": "fetch(`/cart/add.js`, { body: JSON.stringify({ sections: 'cart-drawer,cart-count' }) });",
    "sections/badge-row.liquid": "<div></div>",
    "templates/page.json": '{"sections":{"p":{"type":"main-page"},"b":{"type":"badge-row"}},"order":["p","b"]}',
    "sections/main-page.liquid": "<div data-url=\"{{ routes.root_url }}?section_id=badge-row\">{{ page.content }}</div>",
  });
  const shared = Object.keys(mapOf(root).shared);
  for (const f of ["templates/search.ajax.liquid", "snippets/result.liquid", "templates/product.quick.liquid", "templates/page.data.json", "sections/contact-form.liquid", "sections/cart-drawer.liquid", "sections/badge-row.liquid", "templates/product.quickshop.json", "sections/quick-form.liquid"]) assert.ok(shared.includes(f), `${f} shared`);
  for (const f of ["templates/product.wide.json", "templates/product.classic.liquid", "templates/product.paged.liquid", "sections/grid.liquid", "sections/main-product.liquid"]) assert.ok(!shared.includes(f), `${f} not shared`);
}));

test("--recheck-all runs every page, and its passes are recorded again", () => inTheme((root) => {
  const data = pass(root);
  const r = plan(root, data, { recheckAll: true });
  assert.deepEqual(r.run, PAGES);
  assert.match(r.why.get("/"), /--recheck-all/);
}));

test("another walk version, store or an old pass is not a pass", () => inTheme((root) => {
  const data = pass(root);
  assert.deepEqual(plan(root, data, { walkHash: "w2" }).run, PAGES);
  assert.deepEqual(plan(root, data, { store: "example.myshopify.com" }).run, PAGES);
  assert.deepEqual(plan(root, data, { now: NOW + MAX_AGE_DAYS * DAY }).run, PAGES);
  assert.deepEqual(plan(root, data, { walk: "widths-walk" }).run, PAGES);
  assert.deepEqual(plan(root, data).run, []);
}));

test("a walk's code, the modules it imports and its settings files are part of its key", () => inTheme((root) => {
  put(root, {
    "scripts/qa/a11y-walk.mjs": 'import { pageList } from "./page-list.mjs";\n',
    "scripts/qa/page-list.mjs": "export const pageList = 1;\n",
  });
  const def = { script: "scripts/qa/a11y-walk.mjs", config: ["design/a11y.json"], scope: ["RUNS"] };
  const first = walkHash(root, def, {});
  put(root, { "scripts/qa/page-list.mjs": "export const pageList = 2;\n" });
  const imported = walkHash(root, def, {});
  put(root, { "design/a11y.json": '{"contrast":"brand"}' });
  const config = walkHash(root, def, {});
  const scoped = walkHash(root, def, { RUNS: "1" });
  assert.equal(new Set([first, imported, config, scoped]).size, 4);
  put(root, { "scripts/qa/a11y-walk.mjs": 'import { pageList } from "./page-list.mjs";\r\n' });
  assert.equal(walkHash(root, def, { RUNS: "1" }), scoped);
  const site = (env) => walkHash(root, def, { RUNS: "1", ...env });
  assert.equal(site({ PREVIEW_URL: "https://acme.com.au/?preview_theme_id=1" }), site({ PREVIEW_URL: "https://acme.com.au/?preview_theme_id=2" }), "another preview theme on the same site is the same walk");
  assert.notEqual(site({ PREVIEW_URL: "https://acme.com.au/?preview_theme_id=1" }), site({ PREVIEW_URL: "https://acme.myshopify.com/?preview_theme_id=1" }), "a pass on the myshopify.com address before launch is not a pass on the real domain");
  assert.notEqual(site({}), site({ PRELAUNCH: "1" }), "a pass before launch is not a pass after it");
}));

test("a page with changed pictures waiting for a person is checked again", () => inTheme((root) => {
  const data = pass(root, {}, { walk: "visual-walk" });
  const visual = (pending) => planPages({ ...opts(root, { walk: "visual-walk" }), data, preview: mapOf(root), pending: new Set(pending) });
  assert.deepEqual(visual([]).run, []);
  const r = visual(["/products/tee"]);
  assert.deepEqual(r.run, ["/products/tee"]);
  assert.match(r.why.get("/products/tee"), /waiting for a person/);
}));

test("a walk compared with live reruns when the live theme changed", () => inTheme((root) => {
  const live = mkdtempSync(join(tmpdir(), "ledger-live-"));
  try {
    put(live, THEME);
    const liveMap = () => dependencyMap(themeView([{ dir: live }]));
    const data = recordPages({}, { ...opts(root, { walk: "live-compare-walk" }), preview: mapOf(root), live: liveMap(), at: new Date(NOW - DAY).toISOString() });
    const again = () => planPages({ ...opts(root, { walk: "live-compare-walk" }), data, preview: mapOf(root), live: liveMap(), needsLive: true });
    assert.deepEqual(again().run, []);
    put(live, { "sections/main-product.liquid": `${THEME["sections/main-product.liquid"]}<p>new on live</p>` });
    const r = again();
    assert.deepEqual(r.run, ["/products/tee"]);
    assert.match(r.why.get("/products/tee"), /live theme/);
    assert.deepEqual(planPages({ ...opts(root, { walk: "live-compare-walk" }), data, preview: mapOf(root), live: null, needsLive: true }).run, PAGES);
  } finally { rmSync(live, { recursive: true, force: true }); }
}));

test("the ledger file round-trips, keeps only usable passes, and a broken one is read as empty", () => inTheme((root) => {
  writeLedger(root, pass(root), NOW);
  const back = readLedger(root);
  assert.equal(back.problem, null);
  assert.deepEqual(plan(root, back.data).run, []);
  const old = recordPages({}, { ...opts(root), preview: mapOf(root), at: new Date(NOW - (MAX_AGE_DAYS + 1) * DAY).toISOString() });
  writeLedger(root, old, NOW);
  assert.deepEqual(readLedger(root).data.passes, {});
  assert.deepEqual(readLedger(root).data.files, {});
  writeFileSync(join(root, LEDGER_FILE), "<<<<<<< HEAD\n{}");
  const broken = readLedger(root);
  assert.match(broken.problem, /could not be read/);
  assert.deepEqual(plan(root, broken.data).run, PAGES);
}));

test("rule 6: Claude never writes the ledger by hand; deploy writes it, and reading it stays allowed", () => {
  assert.equal(writesCheckRecord("/r/design/check-ledger.json"), true);
  assert.equal(writesCheckRecord(["D:", "r", "design", "check-ledger.json"].join("\\")), true);
  for (const cmd of ["echo '{}' > design/check-ledger.json", "cp /tmp/l.json design/check-ledger.json", `node -e 'require("fs").writeFileSync("design/check-ledger.json","{}")'`]) assert.equal(bypassesChecks(cmd), true, cmd);
  for (const cmd of ["cat design/check-ledger.json", "git add design/check-ledger.json", "rm design/check-ledger.json", "npm run deploy -- --recheck-all"]) assert.equal(bypassesChecks(cmd), false, cmd);
});

test("a QA pass that lists ledger-skipped pages is accepted for the same code, and refused for any other", () => {
  const p = { codeHash: "abc", store: "acme.myshopify.com", theme: "111", skipped: [{ walk: "accessibility", page: "/", at: "2026-12-09T00:00:00.000Z", theme: "111" }] };
  assert.equal(qaPassVerdict(p, { codeHash: "abc", store: "acme.myshopify.com", theme: "111" }).ok, true);
  assert.equal(qaPassVerdict(p, { codeHash: "abd", store: "acme.myshopify.com", theme: "111" }).ok, false);
});

test("nothing is written under parity/ or design/ until a pass is recorded", () => inTheme((root) => {
  plan(root, {});
  assert.equal(existsSync(join(root, "parity")), false);
  assert.equal(existsSync(join(root, LEDGER_FILE)), false);
  writeLedger(root, pass(root), NOW);
  assert.ok(JSON.parse(readFileSync(join(root, LEDGER_FILE), "utf8")).passes["a11y-walk"]["/"]);
}));

test("the ledger is off, and says why, when the preview cannot be read or a walk is being tried with a change", () => inTheme((root) => {
  const ok = (args) => { const dir = args[args.indexOf("--path") + 1]; put(dir, { "templates/index.json": THEME["templates/index.json"] }); };
  const fail = () => { throw new Error("401 Unauthorized"); };
  const base = { root, store: "acme.myshopify.com", theme: "2", env: {} };
  const used = openLedger({ ...base, run: ok });
  assert.deepEqual(used.notes, []);
  assert.ok(used.plan("scripts/qa/a11y-walk.mjs", "accessibility", { A11Y_PAGES: "/" }));
  for (const [extra, why] of [[{ run: fail }, /could not read the preview's templates and settings \(401 Unauthorized\)/], [{ run: ok, env: { VISUAL_TRY_CSS: "h2{color:red}" } }, /VISUAL_TRY_CSS is set/], [{ run: ok, codeChanged: true }, /code changed after it was pushed/]]) {
    const l = openLedger({ ...base, ...extra });
    assert.match(l.notes[0], why);
    assert.match(l.notes[0], /Every page is checked, and nothing is recorded/);
    assert.equal(l.plan("scripts/qa/a11y-walk.mjs", "accessibility", { A11Y_PAGES: "/" }), null);
  }
}));
