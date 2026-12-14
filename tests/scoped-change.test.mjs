// The scoped lane (npm run deploy -- --scoped): only the walks a change can affect, on the pages
// that render it, and the full run whenever something shared changed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_TEMPLATE_KINDS, dataErrors, editorDiffers, mappingProof, metaobjectTemplatesIn, scopeChange, scopedNotes, scopedNotRun, scopedWalks, templateOfPath, templatesOnlyIn } from "../scripts/scoped-change.mjs";
import { qaPassVerdict } from "../scripts/qa-pass.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

const THEME = {
  "layout/theme.liquid": "{% sections 'header-group' %}\n{{ 'base.css' | asset_url | stylesheet_tag }}\n{{ content_for_layout }}\n{% render 'scripts' %}\n{% sections 'footer-group' %}",
  "sections/header-group.json": '/* auto-generated */\n{"type":"header","name":"Header","sections":{"h":{"type":"header"}},"order":["h"]}',
  "sections/footer-group.json": '{"type":"footer","name":"Footer","sections":{"f":{"type":"footer"}},"order":["f"]}',
  "sections/header.liquid": "<header>{% render 'menu' %}</header>",
  "sections/footer.liquid": "<footer></footer>",
  "snippets/menu.liquid": "<nav></nav>",
  "snippets/scripts.liquid": "<script src=\"{{ 'global.js' | asset_url }}\" defer></script>",
  "assets/base.css": "body{margin:0}",
  "assets/global.js": "console.log(1)",
  "templates/index.json": '/*\n * comment Shopify adds\n */\n{"sections":{"hero":{"type":"hero","blocks":{"q":{"type":"quote"}}}},"order":["hero"]}',
  "templates/product.json": '{"sections":{"main":{"type":"main-product"},"specs":{"type":"specs"}},"order":["main","specs"]}',
  "templates/collection.json": '{"sections":{"main":{"type":"main-collection"}},"order":["main"]}',
  "templates/page.about.json": '{"sections":{"text":{"type":"rich-text"}},"order":["text"]}',
  "templates/page.unvisited.json": '{"sections":{"text":{"type":"lonely"}},"order":["text"]}',
  "templates/cart.json": '{"sections":{"items":{"type":"main-cart-items"}},"order":["items"]}',
  "templates/customers/account.json": '{"sections":{"m":{"type":"main-account"}},"order":["m"]}',
  "templates/collection.app.json.liquid": "{% render 'app-data' %}",
  "sections/main-account.liquid": "<div></div>", "snippets/app-data.liquid": "{}",
  "templates/blog.json": '{"sections":{"b":{"type":"main-blog"}},"order":["b"]}',
  "templates/article.json": '{"sections":{"a":{"type":"main-article"}},"order":["a"]}',
  "sections/hero.liquid": "{{ section.settings.image | image_url: width: 1600 | image_tag }}{% render 'badge' %}{% content_for 'blocks' %}",
  "sections/specs.liquid": "{{ 'specs.css' | asset_url | stylesheet_tag }}<div>{{ product.metafields.custom.size }}</div>{% render 'badge' %}",
  "sections/main-product.liquid": "{% form 'product', product %}{% render 'price', product: product %}{% endform %}",
  "sections/main-collection.liquid": "{% for p in collection.products %}{% render 'card-product', product: p %}{% endfor %}",
  "sections/main-cart-items.liquid": "{% for item in cart.items %}{{ item.title }}{% endfor %}",
  "sections/main-blog.liquid": "{% render 'shared-strip' %}", "sections/main-article.liquid": "{% render 'shared-strip' %}",
  "sections/rich-text.liquid": "<div>{{ section.settings.text }}</div>",
  "sections/lonely.liquid": "<div></div>",
  "sections/orphan.liquid": "<div>nobody places me</div>",
  "snippets/badge.liquid": "<span class=\"badge\"></span>",
  "snippets/shared-strip.liquid": "<div></div>",
  "snippets/price.liquid": "{{ product.price | money }}",
  "snippets/card-product.liquid": "<div class=\"card\">{% render 'price' %}</div>",
  "blocks/quote.liquid": "<blockquote>{{ block.settings.text }}</blockquote>",
  "assets/specs.css": ".specs{display:grid}",
  "assets/unused.js": "export const a = 1;",
  "assets/postcodes-2.json": '{"2000":["Sydney"]}',
  "assets/postcodes-3.json": '{"3000":["Melbourne"]',
  "design/seo-pages.json": JSON.stringify({ brand: "Acme", pages: ["/", "/collections/all", "/products/tee", "/products/FILL-IN", "/pages/contact", "/blogs/news", "/blogs/news/first", "/search?q=a"] }),
  "design/state-pages.json": JSON.stringify({ pages: [{ path: "/products/sold-out-tee", why: "a sold-out product" }, { path: "/cart", why: "the cart page" }, { path: "/pages/devote-qa-page-that-does-not-exist", why: "the 404 page" }] }),
  "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about" }),
};

function fixture(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), "scoped-"));
  for (const [f, text] of Object.entries({ ...THEME, ...extra })) {
    if (text === null) continue;
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return root;
}
const withTheme = (fn, extra) => { const root = fixture(extra); try { return fn(root); } finally { rmSync(root, { recursive: true, force: true }); } };
const plan = (changes, extra) => withTheme((root) => scopeChange({ root, changes }), extra);
const edit = (path, added = [], removed = []) => ({ path, added, removed });
const labels = (walks) => walks.map(([label]) => label);
const URLS = { previewUrl: "https://acme.test/?preview_theme_id=9", liveUrl: "https://acme.test/", runs: "3" };

test("a section used by one template is checked on that template's pages only, with the page walks", () => {
  const p = plan([edit("sections/specs.liquid", ["<p>{{ product.metafields.custom.size }}</p>"])]);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.templates, ["product"]);
  assert.deepEqual(p.pages.all, ["/products/tee", "/products/sold-out-tee"]);
  assert.deepEqual(p.pages.seo, ["/products/tee"]);
  assert.deepEqual(p.pages.one, ["/products/tee"]);
  assert.deepEqual(p.walks, { journeys: true, forms: false, speed: false }, "a product page change runs journeys whatever the lines say");
  assert.deepEqual(labels(scopedWalks(p, URLS)), ["SEO", "accessibility", "widths", "Safari, Firefox and phones", "visual", "live comparison", "journeys"]);
  const about = plan([edit("sections/rich-text.liquid", ["<p></p>"])]);
  assert.deepEqual(about.walks, { journeys: false, forms: false, speed: false });
  assert.deepEqual(labels(scopedWalks(about, URLS)), ["SEO", "accessibility", "widths", "Safari, Firefox and phones", "visual", "live comparison"]);
});

test("a snippet rendered by sections on two templates is checked on both", () => {
  const p = plan([edit("snippets/badge.liquid", ["<span class=\"badge badge--new\"></span>"])]);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.templates, ["index", "product"]);
  assert.deepEqual(p.pages.all, ["/", "/products/tee", "/products/sold-out-tee"]);
  assert.deepEqual(p.pages.one, ["/", "/products/tee"]);
});

test("a theme block placed in a template's JSON maps to that template", () => {
  const p = plan([edit("blocks/quote.liquid", ["<q></q>"])]);
  assert.deepEqual(p.templates, ["index"]);
});

test("an alternate template takes its page from design/template-pages.json", () => {
  const p = plan([edit("sections/rich-text.liquid", ["<p></p>"])]);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.templates, ["page.about"]);
  assert.deepEqual(p.pages.all, ["/pages/about"]);
});

test("a new section is read whole, and a new template counts as its own page", () => {
  const p = plan([{ path: "sections/promo.liquid", isNew: true }, { path: "templates/page.promo.json", isNew: true }], {
    "sections/promo.liquid": "{{ section.settings.image | image_url: width: 800 | image_tag }}",
    "templates/page.promo.json": '{"sections":{"p":{"type":"promo"}},"order":["p"]}',
    "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", "page.promo": ["/pages/promo"] }),
  });
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.templates, ["page.promo"]);
  assert.equal(p.walks.speed, true, "a new image is a speed change");
});

test("anything shared falls back to the full run and says why", () => {
  const cases = [
    ["sections/header.liquid", /header.*shared piece/],
    ["snippets/menu.liquid", /reaches sections\/header\.liquid.*shared piece/],
    ["sections/header-group.json", /section group/],
    ["sections/footer.liquid", /shared piece/],
    ["layout/theme.liquid", /every page/],
    ["assets/base.css", /layout\/theme\.liquid.*every page/],
    ["assets/global.js", /every page/],
    ["snippets/price.liquid", /shared piece/],
    ["snippets/card-product.liquid", /shared piece/],
    ["config/settings_schema.json", /every page/],
    ["locales/en.default.json", /any page/],
  ];
  for (const [path, why] of cases) {
    const p = plan([edit(path, ["x"])]);
    assert.equal(p.full, true, path);
    assert.match(p.why, why, path);
    assert.ok(p.why.startsWith(path), `the reason names the file: ${p.why}`);
  }
});

test("a file that cannot be mapped to a page falls back to the full run", () => {
  const cases = [
    ["sections/orphan.liquid", /not rendered by any template/],
    ["assets/unused.js", /not loaded by name/],
    ["sections/main-account.liquid", /templates\/customers\/account.*template-pages\.json/],
    ["snippets/app-data.liquid", /templates\/collection\.app\.json, a view a script or app fetches/],
    ["scripts/thing.mjs", /not a section, snippet, block, template or asset/],
  ];
  for (const [path, why] of cases) {
    const p = plan([edit(path, ["x"])]);
    assert.equal(p.full, true, path);
    assert.match(p.why, why, path);
  }
  assert.match(plan([]).why, /nothing differs from live/);
  assert.match(plan([{ path: "sections/specs.liquid", error: "git missing" }]).why, /could not be compared/);
});

test("a change that reaches more templates than the cap is shared and takes the full run", () => {
  const extra = { "sections/main-blog.liquid": "{% render 'badge' %}", "sections/main-article.liquid": "{% render 'badge' %}", "sections/main-cart-items.liquid": "{% render 'badge' %}" };
  const p = plan([edit("snippets/badge.liquid", ["x"])], extra);
  assert.equal(p.full, true);
  assert.match(p.why, new RegExp(`reaches 5 kinds of template \\(article, blog, cart, index, product\\), more than ${MAX_TEMPLATE_KINDS}`));
});

test("alternate templates count as their kind, and one nobody listed is opened with ?view=", () => {
  const unlisted = plan([edit("sections/lonely.liquid", ["<p></p>"])]);
  assert.equal(unlisted.full, false, unlisted.why);
  assert.deepEqual(unlisted.pages, { all: ["/pages/contact?view=unvisited"], seo: [], one: ["/pages/contact?view=unvisited"] });
  const extra = { "templates/product.quick.json": '{"sections":{"s":{"type":"specs"}},"order":["s"]}', "templates/product.gift.json": '{"sections":{"s":{"type":"specs"}},"order":["s"]}' };
  const mapped = { ...extra, "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", product: "/products/tee" }) };
  const p = plan([edit("sections/specs.liquid", ["<p></p>"])], mapped);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.templates, ["product", "product.gift", "product.quick"]);
  assert.deepEqual(p.pages.one, ["/products/tee", "/products/tee?view=gift", "/products/tee?view=quick"]);
  assert.deepEqual(p.pages.seo, ["/products/tee"], "a ?view= page is not one for search engines");
});

test("a default template whose kind has alternates is walked only on a page named for it", () => {
  const extra = { "templates/page.json": '{"sections":{"m":{"type":"main-page"}},"order":["m"]}', "sections/main-page.liquid": "<div></div>" };
  const unproven = plan([edit("sections/main-page.liquid", ["<p></p>"])], extra);
  assert.equal(unproven.full, true, "/pages/contact may use page.about or page.unvisited");
  assert.match(unproven.why, /^sections\/main-page\.liquid is on templates\/page, which has alternate templates \(page\.about, page\.unvisited\).*design\/template-pages\.json/);
  assert.doesNotMatch(unproven.why, /page page/);
  const named = plan([edit("sections/main-page.liquid", ["<p></p>"])], { ...extra, "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", page: "/pages/contact" }) });
  assert.equal(named.full, false, named.why);
  assert.deepEqual(named.pages.all, ["/pages/contact"]);
  const alt = plan([edit("sections/specs.liquid", ["<p></p>"])], { "templates/product.quick.json": '{"sections":{"m":{"type":"main-product"}},"order":["m"]}' });
  assert.equal(alt.full, true, "a product page in the lists may use product.quick");
  assert.match(alt.why, /templates\/product, which has alternate templates \(product\.quick\)/);
});

test("content_for 'block' is read with type: anywhere in its arguments", () => {
  const extra = { "sections/header.liquid": "<header>{% render 'menu' %}{% content_for 'block', id: 'promo-1', type: 'promo' %}</header>", "blocks/promo.liquid": "<p></p>",
    "templates/index.json": '{"sections":{"hero":{"type":"hero","blocks":{"q":{"type":"quote"},"p":{"type":"promo"}}}},"order":["hero"]}' };
  const p = plan([edit("blocks/promo.liquid", ["<p>new</p>"])], extra);
  assert.equal(p.full, true, "the header renders it on every page");
  assert.match(p.why, /reaches sections\/header\.liquid/);
  const liquidTag = plan([edit("blocks/promo.liquid", ["x"])], { ...extra, "sections/header.liquid": "{% liquid\n  content_for 'block',\n    id: 'promo-1',\n    type: 'promo'\n%}" });
  assert.equal(liquidTag.full, true, "arguments on later lines");
});

test("an asset only named by a computed name cannot be mapped and takes the full run", () => {
  const extra = { "sections/specs.liquid": "{% assign icon = 'icon-' | append: name | append: '.svg' %}{{ icon | asset_url | image_tag }}", "assets/icon-star.svg": "<svg></svg>" };
  const p = plan([edit("assets/icon-star.svg", ["<svg><path/></svg>"])], extra);
  assert.equal(p.full, true);
  assert.match(p.why, /^assets\/icon-star\.svg is not loaded by name/);
});

test("a data file is followed like any asset: shared, on one template, or named nowhere", () => {
  const inLayout = plan([edit("assets/postcodes-2.json", ["x"])], { "layout/theme.liquid": THEME["layout/theme.liquid"] + "<script>window.pc = {{ 'postcodes-2.json' | asset_url | json }}</script>" });
  assert.equal(inLayout.full, true);
  assert.match(inLayout.why, /^assets\/postcodes-2\.json reaches layout\/theme\.liquid/);
  const onProduct = plan([edit("assets/postcodes-2.json", ["x"])], { "assets/calc.js": "fetch(window.base + 'postcodes-2.json')", "sections/specs.liquid": "{{ 'calc.js' | asset_url | script_tag }}" });
  assert.equal(onProduct.full, false, onProduct.why);
  assert.deepEqual(onProduct.templates, ["product"]);
  assert.deepEqual(onProduct.dataOnly, []);
  assert.equal(onProduct.walks.journeys, true, "the script that reads it is on the product page");
  const liquidData = plan([edit("assets/rates.json.liquid", ["x"])], { "assets/rates.json.liquid": "{{ shop.name | json }}" });
  assert.equal(liquidData.full, true, "a .json.liquid asset is code, and nothing names it");
  assert.match(liquidData.why, /^assets\/rates\.json\.liquid is not loaded by name/);
});

test("a page named in design/template-pages.json is walked only once the catalogue proves it uses that template", () => {
  const cat = (page, extra = {}) => ({ ok: true, from: "admin", templates: { product: { tee: "", quick: "quick" }, collection: { all: "" }, page }, ...extra });
  const extra = { "templates/page.json": '{"sections":{"m":{"type":"main-page"}},"order":["m"]}', "sections/main-page.liquid": "<div></div>" };
  const wrongMap = plan([edit("sections/main-page.liquid", ["<p></p>"])], { ...extra, "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", page: "/pages/about" }) });
  assert.equal(wrongMap.full, false, wrongMap.why);
  assert.deepEqual(wrongMap.mapped, [{ template: "page", path: "/pages/about" }]);
  assert.match(mappingProof(wrongMap.mapped, cat({ about: "about", contact: "" })), /^\/pages\/about uses templates\/page\.about, not templates\/page \(design\/template-pages\.json\)/);
  const right = plan([edit("sections/main-page.liquid", ["<p></p>"])], { ...extra, "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", page: "/pages/contact" }) });
  assert.equal(mappingProof(right.mapped, cat({ about: "about", contact: "" })), null);
  assert.match(mappingProof(right.mapped, cat({ about: "about", contact: "summer" })), /^\/pages\/contact uses templates\/page\.summer/, "stale: reassigned in the admin");
  const about = plan([edit("sections/rich-text.liquid", ["<p></p>"])]);
  assert.deepEqual(about.mapped, [{ template: "page.about", path: "/pages/about" }]);
  assert.equal(mappingProof(about.mapped, cat({ about: "about" })), null);
  assert.match(mappingProof(about.mapped, cat({ about: "" })), /uses templates\/page, not templates\/page\.about/);
  assert.match(mappingProof(about.mapped, cat({ contact: "" })), /^\/pages\/about is not in the catalogue/);
  assert.match(mappingProof(about.mapped, cat(null)), /could not read which template pages use.*read_content/);
  assert.match(mappingProof(about.mapped, { ok: false, miss: "no store auth" }), /^design\/template-pages\.json cannot be checked.*no store auth.*shopify store auth/);
  assert.match(mappingProof(about.mapped, { ok: true, from: "storefront", products: [] }), /cannot be checked.*not from the Admin API/);
  assert.match(mappingProof(about.mapped, { ok: true, from: "admin", products: [] }), /cannot be checked.*before it read templates/, "a catalogue kept from an older kit has no templates");
  assert.equal(mappingProof([{ template: "product.quick", path: "/products/quick" }], cat({})), null);
  assert.equal(mappingProof([{ template: "product", path: "/products/tee" }], cat({})), null);
  assert.equal(mappingProof([{ template: "product.quick", path: "/products/tee?view=quick" }], { ok: false, miss: "x" }), null, "?view= proves itself");
  assert.equal(mappingProof([{ template: "cart", path: "/cart" }], { ok: false, miss: "x" }), null, "nothing can be assigned another cart template");
  assert.match(mappingProof([{ template: "page", path: "/products/tee" }], cat({})), /^\/products\/tee is a product page, so templates\/page never draws it/);
  assert.match(mappingProof([{ template: "article.long", path: "/blogs/news/first" }], cat({})), /catalogue does not know which template articles use/);
  assert.match(mappingProof([{ template: "metaobject/book", path: "/pages/books/dune" }], cat({})), /catalogue does not know which template metaobject\/book/);
  assert.equal(mappingProof([], { ok: false }), null, "nothing mapped, nothing to check");
});

test("metaobject templates are read for the editor-file comparison", () => {
  withTheme((root) => {
    assert.deepEqual(metaobjectTemplatesIn(root), []);
    mkdirSync(join(root, "templates", "metaobject"), { recursive: true });
    writeFileSync(join(root, "templates", "metaobject", "book.json"), "{}");
    writeFileSync(join(root, "templates", "metaobject", "notes.txt"), "");
    assert.deepEqual(metaobjectTemplatesIn(root), ["templates/metaobject/book.json"]);
  });
});

test("a template on live or the preview that the repo lacks takes the full run", () => {
  withTheme((root) => {
    const other = mkdtempSync(join(tmpdir(), "scoped-live-"));
    try {
      for (const f of ["templates/product.gift.json", "templates/index.json", "templates/metaobject/book.json", "templates/customers/login.liquid"]) {
        mkdirSync(dirname(join(other, f)), { recursive: true });
        writeFileSync(join(other, f), "{}");
      }
      const missing = templatesOnlyIn(root, [other]);
      assert.deepEqual(missing, ["templates/customers/login.liquid", "templates/metaobject/book.json", "templates/product.gift.json"]);
      const p = scopeChange({ root, changes: [edit("sections/specs.liquid", ["<p></p>"])], elsewhere: missing });
      assert.equal(p.full, true);
      assert.match(p.why, /^templates\/customers\/login\.liquid is on live or the preview but not in the repo \(and 2 more\)/);
      assert.equal(scopeChange({ root, changes: [edit("sections/specs.liquid", ["<p></p>"])], elsewhere: [] }).full, false);
    } finally { rmSync(other, { recursive: true, force: true }); }
  });
});

test("a file a render, section or content_for could reach through a variable name takes the full run", () => {
  const cases = [
    ["sections/main-blog.liquid", "{% render block_snippet %}", "snippets/badge.liquid", /^snippets\/badge\.liquid may be drawn by \{% render <variable> %\} in sections\/main-blog\.liquid/],
    ["sections/main-blog.liquid", "{%- include name, x: 1 -%}", "snippets/badge.liquid", /\{% include <variable> %\}/],
    ["sections/main-blog.liquid", "{% liquid\n  assign s = 'badge'\n  render s\n%}", "snippets/badge.liquid", /\{% render <variable> %\}/],
    ["sections/main-blog.liquid", "{% content_for 'block', id: 'x', type: block.type %}", "blocks/quote.liquid", /\{% content_for 'block', type: <variable> %\}/],
    ["templates/page.liquid", "{% section page_section %}", "snippets/badge.liquid", /^snippets\/badge\.liquid reaches sections\/hero\.liquid, which may be drawn by \{% section <variable> %\} in templates\/page\.liquid/],
  ];
  for (const [where, tag, changed, why] of cases) {
    const p = plan([edit(changed, ["x"])], { [where]: tag });
    assert.equal(p.full, true, `${tag} / ${changed}`);
    assert.match(p.why, why, `${tag} / ${changed}`);
  }
  const section = plan([edit("sections/specs.liquid", ["<p></p>"])], { "sections/main-blog.liquid": "{% render block_snippet %}" });
  assert.equal(section.full, false, "a variable render reaches snippets, not sections");
  const prose = plan([edit("snippets/badge.liquid", ["x"])], { "sections/main-blog.liquid": "<p>We render things for {{ shop.name }}</p>{% render 'shared-strip' %}" });
  assert.equal(prose.full, false, prose.why);
  const notTags = {
    "sections/main-blog.liquid": [
      "{% comment %}\n  section so we assign the id\n{% endcomment %}",
      "{% # render name %}",
      '<div class="quick-shop\n  section\n  js-container">',
      "{% for block in section.blocks %}{% render block %}{% endfor %}",
      "{% liquid\n  render block\n%}",
      "{% render 'shared-strip' %}",
    ].join("\n"),
  };
  const plain = plan([edit("snippets/badge.liquid", ["x"])], notTags);
  assert.equal(plain.full, false, `comments, a class list and {% render block %} draw no file by a variable name: ${plain.why}`);
});

test("any editor-owned file that differs from live takes the full run", () => {
  const p = plan([edit("sections/specs.liquid", ["<p></p>"])]);
  assert.equal(p.full, false);
  withTheme((root) => {
    const q = scopeChange({ root, changes: [edit("sections/specs.liquid", ["<p></p>"])], editorDiff: ["config/settings_data.json"] });
    assert.equal(q.full, true);
    assert.match(q.why, /^config\/settings_data\.json differs from live.*any page/);
  });
  const base = mkdtempSync(join(tmpdir(), "scoped-editor-"));
  try {
    const put = (dir, f, t) => { mkdirSync(dirname(join(base, dir, f)), { recursive: true }); writeFileSync(join(base, dir, f), t); };
    put("live", "config/settings_data.json", '{"colors":"red"}'); put("repo", "config/settings_data.json", '{"colors":"red"}'); put("preview", "config/settings_data.json", '{"colors":"blue"}');
    put("live", "templates/product.json", "{}"); put("repo", "templates/product.json", "{}"); put("preview", "templates/product.json", "{}");
    put("repo", "templates/page.new.json", "{}");
    const files = ["config/settings_data.json", "templates/product.json", "templates/page.new.json"];
    assert.deepEqual(editorDiffers(join(base, "live"), [join(base, "repo"), join(base, "preview")], files), ["config/settings_data.json"], "the preview's copy counts too; a file live lacks is a new file, not a difference");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("speed runs for CSS inside a changed section, journeys for CSS on a shopping page", () => {
  const inline = plan([edit("sections/rich-text.liquid", [".rt{gap:2rem}"])], { "sections/rich-text.liquid": "<div class=\"rt\"></div>{% stylesheet %}.rt{gap:1rem}{% endstylesheet %}" });
  assert.equal(inline.walks.speed, true);
  const atc = plan([edit("assets/specs.css", [".btn-atc{display:none}"])]);
  assert.equal(atc.walks.journeys, true);
  assert.equal(atc.walks.speed, true);
  const aboutCss = plan([edit("assets/about.css", [".a{color:red}"])], { "assets/about.css": ".a{}", "sections/rich-text.liquid": "{{ 'about.css' | asset_url | stylesheet_tag }}" });
  assert.deepEqual(aboutCss.walks, { journeys: false, forms: false, speed: true });
});

test("metaobject templates are part of the map", () => {
  const extra = { "templates/metaobject/book.json": '{"sections":{"b":{"type":"book-hero"}},"order":["b"]}', "sections/book-hero.liquid": "<div></div>" };
  const unnamed = plan([edit("sections/book-hero.liquid", ["x"])], extra);
  assert.equal(unnamed.full, true);
  assert.match(unnamed.why, /templates\/metaobject\/book.*template-pages\.json/);
  const named = plan([edit("sections/book-hero.liquid", ["x"])], { ...extra, "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about", "metaobject/book": "/pages/books/dune" }) });
  assert.equal(named.full, false, named.why);
  assert.deepEqual(named.pages.all, ["/pages/books/dune"]);
});

test("the output says forms reads every sitemap page, and data nothing names was not walked", () => {
  const form = plan([edit("sections/main-product.liquid", ["{% form 'product', product %}"])]);
  assert.ok(scopedNotes(form).some((n) => /forms reads the homepage and every page in the live sitemap/.test(n)));
  const data = plan([edit("assets/postcodes-2.json", ["x"])]);
  assert.ok(scopedNotes(data).some((n) => /^data only, check the data: assets\/postcodes-2\.json \(no theme file names it, so no page walk opened it\)/.test(n)));
  assert.ok(scopedNotRun(data).some((l) => /no theme file names it/.test(l)), "and the QA pass says so");
});

test("an asset JSON data file needs no page walks: data only, check the data", () => {
  const p = plan([edit("assets/postcodes-2.json", ['"2001":["Sydney"]'])]);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.dataOnly, ["assets/postcodes-2.json"]);
  assert.deepEqual(p.pages.all, []);
  assert.deepEqual(scopedWalks(p, URLS), []);
  const left = scopedNotRun(p);
  assert.ok(left.some((l) => /^data only, check the data: assets\/postcodes-2\.json/.test(l)), left.join(" | "));
  for (const w of ["visual", "accessibility", "SEO", "widths", "live comparison", "journeys", "forms", "speed", "carry-over"]) assert.ok(left.some((l) => l.includes(w)), w);
});

test("a data file that does not parse is named before anything is pushed", () => {
  withTheme((root) => {
    assert.deepEqual(dataErrors(root, [{ path: "assets/postcodes-2.json" }]), []);
    const bad = dataErrors(root, [{ path: "assets/postcodes-3.json" }, { path: "sections/specs.liquid" }]);
    assert.equal(bad.length, 1);
    assert.match(bad[0], /^assets\/postcodes-3\.json: /);
  });
});

test("a data file beside a section change: the section's pages are walked and the data is listed", () => {
  const p = plan([edit("assets/postcodes-2.json", ["x"]), edit("sections/specs.liquid", ["<p></p>"])]);
  assert.equal(p.full, false, p.why);
  assert.deepEqual(p.dataOnly, ["assets/postcodes-2.json"]);
  assert.deepEqual(p.templates, ["product"]);
});

test("journeys, forms and speed run only when the change can affect them", () => {
  const form = plan([edit("sections/main-product.liquid", ["{% form 'product', product, id: 'buy' %}"])]);
  assert.equal(form.full, false, form.why);
  assert.deepEqual(form.walks, { journeys: true, forms: true, speed: false });
  const cart = plan([edit("sections/main-cart-items.liquid", ["<p>{{ item.quantity }}</p>"])]);
  assert.equal(cart.walks.journeys, true, "cart");
  assert.deepEqual(cart.pages.all, ["/cart"]);
  const image = plan([edit("sections/specs.liquid", ["{{ product.featured_image | image_url: width: 600 | image_tag }}"])]);
  assert.deepEqual(image.walks, { journeys: true, forms: false, speed: true });
  const css = plan([edit("assets/specs.css", [".specs{gap:1rem}"])]);
  assert.equal(css.full, false, css.why);
  assert.deepEqual(css.templates, ["product"]);
  assert.equal(css.walks.speed, true, "CSS loaded by the section is a speed change");
  const all = labels(scopedWalks(form, URLS));
  assert.deepEqual(all, ["forms", "SEO", "accessibility", "widths", "Safari, Firefox and phones", "visual", "live comparison", "journeys"]);
});

test("each walk gets its own page filter with the right pages", () => {
  const p = plan([edit("sections/specs.liquid", ["{{ 'x.png' | asset_url | image_tag }}", "{% form 'contact' %}{% endform %}", "{% render 'variant-picker' %}"])]);
  const env = Object.fromEntries(scopedWalks(p, URLS).map(([label, script, e]) => [label, { script, ...e }]));
  const all = "/products/tee,/products/sold-out-tee", one = "/products/tee";
  assert.equal(env.forms.FORMS_PAGES, all);
  assert.equal(env.SEO.SEO_PAGES, one);
  assert.equal(env.accessibility.A11Y_PAGES, all);
  assert.equal(env.widths.WIDTH_PAGES, one);
  assert.equal(env["Safari, Firefox and phones"].BROWSERS_PAGES, one);
  assert.equal(env.visual.VISUAL_PAGES, all);
  assert.equal(env["live comparison"].LIVE_PAGES, all);
  assert.equal(env.speed.SPEED_PAGES, one);
  assert.equal(env.speed.RUNS, "3");
  assert.equal(env.journeys.LIVE_URL, URLS.liveUrl);
  for (const e of Object.values(env)) assert.equal(e.PREVIEW_URL, URLS.previewUrl);
  assert.equal(env.visual.script, "scripts/qa/visual-walk.mjs");
  const before = labels(scopedWalks(p, { ...URLS, prelaunch: true }));
  assert.ok(!before.includes("live comparison") && !before.includes("journeys"), "before launch live is the old site");
});

test("the QA pass lists every walk and page the scoped lane left out", () => {
  const p = plan([edit("snippets/badge.liquid", ["<i></i>"])]);
  const left = scopedNotRun(p, { statesMissing: true });
  assert.match(left[0], /^carry-over/);
  assert.ok(left.some((l) => /^accessibility, visual and live comparison on every page except \/, \/products\/tee, \/products\/sold-out-tee$/.test(l)), left.join(" | "));
  assert.ok(left.some((l) => /^widths and Safari, Firefox and phones on every page except \/, \/products\/tee$/.test(l)));
  assert.ok(left.some((l) => /^SEO on every page except \/, \/products\/tee$/.test(l)));
  assert.ok(!left.some((l) => /^journeys/.test(l)), "badge is on the product page, so journeys ran");
  assert.ok(left.some((l) => /^forms \(/.test(l)));
  assert.ok(left.some((l) => /^speed \(/.test(l)));
  assert.ok(left.some((l) => /state-pages\.json/.test(l)));
  const cart = plan([edit("sections/main-cart-items.liquid", ["<p></p>"])]);
  assert.ok(scopedNotRun(cart).some((l) => /^SEO \(none of these pages/.test(l)), "the cart is not an SEO page");
  assert.ok(!labels(scopedWalks(cart, URLS)).includes("SEO"));
  const before = scopedNotRun(p, { prelaunch: true });
  assert.ok(before.some((l) => /^live comparison \(/.test(l)));
});

test("approve and release refuse a scoped pass that is not for this exact code", () => {
  const pass = { codeHash: "abc", store: "acme.myshopify.com", theme: "9", lane: "scoped", pages: ["/products/tee"], notRun: ["carry-over"] };
  assert.equal(qaPassVerdict(pass, { codeHash: "abc", store: "acme.myshopify.com", theme: "9" }).ok, true);
  assert.match(qaPassVerdict(pass, { codeHash: "def", store: "acme.myshopify.com", theme: "9" }).why, /code changed/);
});

test("pages are matched to the template that renders them", () => {
  const cases = {
    "/": "index", "/products/tee": "product", "/collections/all/products/tee": "product", "/collections/all": "collection",
    "/collections": "list-collections", "/pages/contact": "page", "/blogs/news": "blog", "/blogs/news/tagged/x": "blog",
    "/blogs/news/first": "article", "/search?q=a": "search", "/cart": "cart", "/account/login": "customers/login",
    "/pages/devote-qa-page-that-does-not-exist": "404", "/products/tee?view=quick": "product.quick", "/somewhere/else": null,
  };
  for (const [path, t] of Object.entries(cases)) assert.equal(templateOfPath(path), t, path);
});

test("--scoped with --small, --skip-walks, --pull or --with-json stops before anything runs", () => {
  const deploy = (...a) => spawnSync(process.execPath, [join(KIT, "scripts", "deploy.mjs"), "--store", "acme.myshopify.com", "--theme", "2", "--scoped", ...a], { encoding: "utf8" });
  for (const f of ["--small", "--skip-walks", "--pull", "--with-json"]) {
    const r = deploy(f);
    assert.equal(r.status, 1, f);
    assert.match(r.stdout, /--scoped cannot go with/, f);
  }
});
