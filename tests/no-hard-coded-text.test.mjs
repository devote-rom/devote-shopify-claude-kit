// The hard-coded text guard's rules, and the proof: a section with typed-in copy fails, and the
// same section with its copy in settings passes. Run with: npm test
//
// If you change a rule in scripts/qa/no-hard-coded-text.mjs, change its case here in the same commit.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { findHardCoded, addedFindings, countKeys, isAllowed } from "../scripts/qa/no-hard-coded-text.mjs";

const GUARD = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "qa", "no-hard-coded-text.mjs");
const texts = (src) => findHardCoded(src).map((f) => f.text);

test("flags what one build shipped: text, labels and store details typed into Liquid", () => {
  const src = [
    '<p class="note">Order by 2pm for same-day dispatch</p>',
    "<address>12 Example St, Cairns QLD 4870</address>",
    "<a href=\"tel:0700000000\">07 0000 0000</a>",
    "<button>Remove</button>",
    "<span>{{ cart.item_count }} items</span>",
    '<input type="search" placeholder="Search products">',
    '<img src="{{ img | image_url: width: 400 }}" alt="Store front">',
    '<button aria-label="Close">{% render "icon-close" %}</button>',
    '<input type="submit" value="Subscribe">',
    "{{ 'Shop now' }}",
    "{{ section.settings.heading | default: 'Our story' }}",
    "{% render 'button', label: 'Shop now', style: 'primary' %}",
    "{% liquid\n  assign button_text = 'Add to cart'\n  echo 'Free shipping'\n%}",
  ].join("\n");
  const got = texts(src);
  for (const t of ["Order by 2pm for same-day dispatch", "12 Example St, Cairns QLD 4870", "Remove", "items",
    "Search products", "Store front", "Close", "Subscribe", "Shop now", "Our story", "Add to cart", "Free shipping"]) {
    assert.ok(got.includes(t), `missed "${t}" (got ${JSON.stringify(got)})`);
  }
  assert.ok(!got.includes("primary"), "a style name is not a label");
  assert.equal(findHardCoded(src).find((f) => f.text === "Remove").line, 4);
  assert.equal(findHardCoded(src).find((f) => f.text === "Add to cart").line, 14);
});

test("passes settings, translations, schema, code and punctuation", () => {
  const src = [
    "<h2>{{ section.settings.heading | escape }}</h2>",
    "<p>{{ settings.store_phone | escape }}</p>",
    "<button>{{ 'products.product.add_to_cart' | t }}</button>",
    "<span>{{ 'cart.items_left' | t: count: cart.item_count }}</span>",
    '<img alt="{{ image.alt | escape }}" src="{{ image | image_url: width: 400 }}">',
    '<button aria-label="{{ \'accessibility.close\' | t }}">&times;</button>',
    "<span>&nbsp;|&nbsp;</span> <span>/</span> <span>{{ a }} &ndash; {{ b }}</span> <span>(12)</span> <span>{{ w }} x {{ h }}</span>",
    "{{ 'component-cart.css' | asset_url | stylesheet_tag }} {{ 'icon-close.svg' | inline_asset_content }}",
    "<div class=\"{% if x %}is-active{% endif %} grid--{{ n }}\"></div>",
    "{% capture css %}.a { color: {{ c }}; } width: 100%;{% endcapture %}",
    "{%- if a -%}true{%- else -%}false{%- endif -%}",
    "{% assign heading_tag = 'h2' %}{% if product.type == 'Fishing Rods' %}{% endif %}",
    "<script>const label = 'Added to cart';</script>",
    "<style>.x::after { content: 'New'; }</style>",
    "{% comment %}Shown under the price{% endcomment %}<!-- old banner -->",
    '{% schema %}{ "name": "Promo", "settings": [{ "type": "text", "id": "heading", "default": "Big sale" }] }{% endschema %}',
  ].join("\n");
  assert.deepEqual(findHardCoded(src), []);
});

// A theme that switches a heading between h1 and h2 builds the tag name in Liquid. Read as text, its
// attributes failed as `text "class="section__block ..." >"` on a section with no typed-in copy.
test("a tag whose name is built in Liquid is a tag, and typed-in text inside it still fails", () => {
  const clean = [
    '<{% if block.settings.heading_h1 %}h1{% else %}h2{% endif %} class="section__block section__block--heading md-down:px-gutter {{ block.settings.heading_size }}" {{ block.shopify_attributes }}>',
    '  <span class="contained-heading inline-block">{{- collection.title | escape -}}</span>',
    "</{% if block.settings.heading_h1 %}h1{% else %}h2{% endif %}>",
    '<{%- if link == blank -%}button{%- else -%}a{%- endif -%} class="btn" {% if link == blank %}role="link" aria-disabled="true"{% else %}href="{{ link }}"{% endif %}>{{ block.settings.label | escape }}</{%- if link == blank -%}button{%- else -%}a{%- endif -%}>',
    '<{{ heading_tag }} class="title">{{ section.settings.heading | escape }}</{{ heading_tag }}>',
    "<h{{ level }} class=\"title\">{{ section.settings.heading | escape }}</h{{ level }}>",
  ].join("\n");
  assert.deepEqual(findHardCoded(clean), []);

  const typed = [
    '<{% if x %}h1{% else %}h2{% endif %} class="a">Free shipping</{% if x %}h1{% else %}h2{% endif %}>',
    '<{{ tag }} class="b" aria-label="Close menu"></{{ tag }}>',
    "<{{ tag }} class=\"c\">{{ 'Shop now' }}</{{ tag }}>",
  ].join("\n");
  assert.deepEqual(findHardCoded(typed), [
    { line: 1, kind: "text", text: "Free shipping" },
    { line: 2, kind: "aria-label=", text: "Close menu" },
    { line: 3, kind: "liquid string", text: "Shop now" },
  ]);
});

// A "<" in prose before Liquid is not a tag. Its finding reads as it did before tags named in Liquid
// were known, so a baseline key written then still matches, and nothing the guard puts in its place
// shows in the text.
test("a < in prose before Liquid reports the text as it always did", () => {
  assert.deepEqual(texts("<p>Only <{{ n }} left, hurry up friend</p>"), ["Only < left, hurry up friend"]);
  assert.deepEqual(texts("<p>Save <{{ n }}% today only</p>"), ["Save < % today only"]);
  assert.deepEqual(texts("<p>I like <{% if a %} Free shipping{% endif %}</p>"), ["I like <", "Free shipping"]);
  assert.deepEqual(texts("<span>Total <{% assign q = 1 %}Free delivery here</span>"), ["Total <", "Free delivery here"]);
});

// The words after such a "<" are not a tag's attributes, even with a ">" further on: read that way,
// "Save <{{ n }}% off. Free shipping over now > 50" reported only "Save".
test("a < before Liquid in prose is not read as a tag up to a later >", () => {
  assert.deepEqual(texts("<p>Save <{{ n }}% off. Free shipping over now > 50</p>"), ["Save < % off. Free shipping over now > 50"]);
  assert.deepEqual(texts("<p>Save <{{ n }} off. Free shipping over now > 50</p>"), ["Save < off. Free shipping over now > 50"]);
  assert.deepEqual(texts("<p>Save <{% if a %}big{% endif %} today > now</p>"), ["Save <", "big", "today > now"]);
  assert.deepEqual(texts([
    "<{{ tag }} {{ block.shopify_attributes }}>{{ x }}</{{ tag }}>",
    '<{{ tag }}\n  class="a"\n>{{ x }}</{{ tag }}>',
    '<{% if h1 %}h1{% else %}h2{% endif %} class="a" {{ attrs }}>{{ x }}</{% if h1 %}h1{% else %}h2{% endif %}>',
    "<h{{ level }}>{{ x }}</h{{ level }}>",
  ].join("\n")), []);
});

// A tag whose name is typed and whose attributes Liquid adds stays a tag, whatever the attributes:
// <product-form{% if x %} hidden{% endif %}> failed as text "<product-form" on one theme.
test("Liquid after a typed tag name adds attributes, even a bare one like hidden", () => {
  assert.deepEqual(texts([
    "<product-form{% if show_reseller %} hidden{% endif %}>",
    "</product-form>",
    '<div{% if x %} hidden{% endif %} class="a">{{ x }}</div>',
    "<button{%- if sold_out %} disabled{% endif -%}>{{ label }}</button>",
    "<h{{ level }}>{{ x }}</h{{ level }}>",
  ].join("\n")), []);
  assert.deepEqual(texts('<div{% if x %} hidden{% endif %} title="Free shipping">Sold out</div>'), ["Free shipping", "Sold out"]);
  assert.deepEqual(texts("<p>Save <{{ n }}% off. Free shipping over now > 50</p>"), ["Save < % off. Free shipping over now > 50"]);
  assert.deepEqual(texts("<p>Save <{% if a %}big{% endif %} today > now</p>"), ["Save <", "big", "today > now"]);
});

test("an exception passes only with the marker and a reason", () => {
  assert.deepEqual(texts("{% # hard-coded-ok: brand name, never changes %}\n<span>Devote</span>"), []);
  assert.deepEqual(texts("<span>Devote</span>{% # hard-coded-ok: brand name %}"), []);
  assert.deepEqual(texts("{% # hard-coded-ok %}\n<span>Devote</span>"), ["Devote"]);
});

test("allowlist: punctuation, entities, numbers and separators carry no words", () => {
  for (const t of ["&nbsp;", " | ", "/", "&mdash;", "(3)", "4.5", "x", "•", "&#10095;", "100%"]) assert.ok(isAllowed(t), t);
  for (const t of ["Free shipping", "or", "Filter", "QLD"]) assert.ok(!isAllowed(t), t);
});

test("text the theme already had is inherited; only what the build adds fails", () => {
  const before = "<p>Sold out</p><p>Sold out</p>";
  const after = "<p>Sold out</p><p>Sold out</p><p>Sold out</p><p>Ships today</p>";
  const added = addedFindings(findHardCoded(after), countKeys(findHardCoded(before)));
  assert.deepEqual(added.map((f) => f.text), ["Sold out", "Ships today"]);
});

test("the guard fails a new section with typed-in copy, then passes once the copy is in settings", () => {
  const repo = mkdtempSync(join(tmpdir(), "hard-coded-"));
  try {
    // A git hook sets GIT_DIR and GIT_INDEX_FILE. Inherited, `git init` here re-initialises the
    // kit's own repo as bare (it did, the first time this ran from the pre-commit hook).
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const sh = (...a) => execFileSync("git", a, { cwd: repo, stdio: "ignore", env });
    for (const d of ["sections", "snippets", "blocks", "scripts/qa"]) mkdirSync(join(repo, d), { recursive: true });
    copyFileSync(GUARD, join(repo, "scripts", "qa", "no-hard-coded-text.mjs"));
    for (const f of ["platform.mjs", "live-synced.mjs"]) copyFileSync(join(dirname(GUARD), "..", f), join(repo, "scripts", f));
    // The theme as first pulled already has some typed-in text. That is inherited, not this build's.
    writeFileSync(join(repo, "sections", "old-footer.liquid"), "<p>Copyright</p>\n");
    sh("init", "-q"); sh("add", "-A");
    sh("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "The live theme as it stood");
    const run = () => spawnSync(process.execPath, [join(repo, "scripts", "qa", "no-hard-coded-text.mjs")], { encoding: "utf8", env });

    assert.equal(run().status, 0, "the theme as pulled passes");

    writeFileSync(join(repo, "sections", "store-info.liquid"), [
      "<div class=\"store-info\">",
      "  <h2>Visit Us</h2>",
      "  <p>Open 7 days, 8am to 5pm</p>",
      "  <a href=\"tel:0700000000\">Call 07 0000 0000</a>",
      "</div>",
      '{% schema %}{ "name": "Store info", "settings": [] }{% endschema %}',
    ].join("\n"));
    let r = run();
    assert.equal(r.status, 1, "hard-coded copy fails");
    assert.match(r.stdout, /sections\/store-info\.liquid:2: text "Visit Us"/);
    assert.match(r.stdout, /sections\/store-info\.liquid:3: text "Open 7 days, 8am to 5pm"/);
    assert.match(r.stdout, /sections\/store-info\.liquid:4: text "Call 07 0000 0000"/);
    assert.doesNotMatch(r.stdout, /old-footer/, "inherited text is not this build's");

    writeFileSync(join(repo, "sections", "store-info.liquid"), [
      "<div class=\"store-info\">",
      "  <h2>{{ section.settings.heading | escape }}</h2>",
      "  <p>{{ settings.store_hours | escape }}</p>",
      "  <a href=\"tel:{{ settings.store_phone | remove: ' ' }}\">{{ section.settings.call_label | replace: '[phone]', settings.store_phone | escape }}</a>",
      "</div>",
      '{% schema %}{ "name": "Store info", "settings": [',
      '  { "type": "text", "id": "heading", "label": "Heading", "default": "Visit Us" },',
      '  { "type": "text", "id": "call_label", "label": "Call label", "default": "Call [phone]" }',
      "] }{% endschema %}",
    ].join("\n"));
    r = run();
    assert.equal(r.status, 0, `copy in settings passes (got: ${r.stdout})`);

    // An inherited file the build edits: only the new line fails.
    writeFileSync(join(repo, "sections", "old-footer.liquid"), "<p>Copyright</p>\n<p>Made in Cairns</p>\n");
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /sections\/old-footer\.liquid:2: text "Made in Cairns"/);
    assert.doesNotMatch(r.stdout, /Copyright/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// On a long-lived brand repo (Dec 2026) this guard failed every push on text that came in with Live
// Sync commits (other teams' work on live), because it compared with the first pull only.
test("text a Live Sync brought in is live's and passes; the same text in the branch's commit fails", () => {
  const repo = mkdtempSync(join(tmpdir(), "hard-coded-live-sync-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const sh = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, stdio: ["ignore", "pipe", "ignore"], env }).toString().trim();
    const commit = (msg) => { sh("add", "-A", "--", "sections"); sh("commit", "-qm", msg); return sh("rev-parse", "HEAD"); };
    for (const d of ["sections", "scripts/qa"]) mkdirSync(join(repo, d), { recursive: true });
    copyFileSync(GUARD, join(repo, "scripts", "qa", "no-hard-coded-text.mjs"));
    const scripts = join(dirname(GUARD), "..");
    for (const f of readdirSync(scripts)) if (f.endsWith(".mjs")) copyFileSync(join(scripts, f), join(repo, "scripts", f));
    const put = (f, body) => writeFileSync(join(repo, "sections", f), body);
    const run = () => spawnSync(process.execPath, [join(repo, "scripts", "qa", "no-hard-coded-text.mjs")], { encoding: "utf8", env });
    put("old.liquid", "<p>Copyright</p>\n");
    sh("init", "-q");
    const first = commit("The live theme as it stood");

    put("banner.liquid", "<p>Winter sale</p>\n");
    commit("Live Sync (another team's banner)");
    let r = run();
    assert.equal(r.status, 0, `text live already had passes (got: ${r.stdout})`);

    put("mine.liquid", "<p>Winter sale</p>\n");
    commit("feat: my section");
    put("banner.liquid", "<p>Winter sale</p>\n<p>Ends Sunday</p>\n");
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /sections\/mine\.liquid:1: text "Winter sale"/);
    assert.match(r.stdout, /sections\/banner\.liquid:2: text "Ends Sunday"/);
    assert.doesNotMatch(r.stdout, /banner\.liquid:1:/);

    // A file a Live Sync deleted is gone from live; the task adding it back owns its text.
    rmSync(join(repo, "sections", "old.liquid"));
    commit("Live Sync (live dropped the old section)");
    put("old.liquid", "<p>Copyright</p>\n");
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /sections\/old\.liquid:1: text "Copyright"/);
    rmSync(join(repo, "sections", "old.liquid"));

    // A written baseline keeps its counts; a Live Sync after its from commit still counts on top.
    put("mine.liquid", "<p>{{ section.settings.x }}</p>\n");
    put("banner.liquid", "<p>Winter sale</p>\n");
    execFileSync(process.execPath, [join(repo, "scripts", "qa", "no-hard-coded-text.mjs"), "--write-baseline", "--from", first], { env, stdio: "ignore" });
    r = run();
    assert.equal(r.status, 0, `a Live Sync newer than the baseline's from still counts (got: ${r.stdout})`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// A long-lived brand repo (Dec 2026): another task's text reached master through a release merge years
// ago. A fresh hotfix from master plus a Live Sync that left the file alone failed on it anyway.
test("text master got through a release merge, left alone by the Live Sync, is live's; the hotfix's own text fails", () => {
  const repo = mkdtempSync(join(tmpdir(), "hard-coded-release-merge-"));
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const sh = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, stdio: ["ignore", "pipe", "ignore"], env }).toString().trim();
    const commit = (msg) => { sh("add", "-A", "--", "sections"); sh("commit", "-qm", msg); };
    for (const d of ["sections", "scripts/qa"]) mkdirSync(join(repo, d), { recursive: true });
    copyFileSync(GUARD, join(repo, "scripts", "qa", "no-hard-coded-text.mjs"));
    const scripts = join(dirname(GUARD), "..");
    for (const f of readdirSync(scripts)) if (f.endsWith(".mjs")) copyFileSync(join(scripts, f), join(repo, "scripts", f));
    const put = (f, body) => writeFileSync(join(repo, "sections", f), body);
    const run = () => spawnSync(process.execPath, [join(repo, "scripts", "qa", "no-hard-coded-text.mjs")], { encoding: "utf8", env });
    put("old.liquid", "<p>{{ section.settings.x }}</p>\n");
    sh("init", "-q");
    commit("The live theme as it stood");
    sh("branch", "-M", "master");
    sh("checkout", "-qb", "release/01-12-2026");
    put("exist.liquid", "<p>Feel alive</p>\n");
    commit("feat: another task's section");
    sh("checkout", "-q", "master");
    sh("merge", "--no-ff", "-qm", "Merge branch 'release/01-12-2026'", "release/01-12-2026");
    sh("checkout", "-qb", "hotfix/new-task");
    put("old.liquid", "<p>{{ section.settings.y }}</p>\n");
    commit("Live Sync");
    let r = run();
    assert.equal(r.status, 0, `text released through master passes (got: ${r.stdout})`);

    put("exist.liquid", "<p>Feel alive</p>\n<p>Season two</p>\n");
    put("mine.liquid", "<p>Feel alive</p>\n");
    commit("feat: the task's own work");
    r = run();
    assert.equal(r.status, 1);
    assert.match(r.stdout, /sections\/exist\.liquid:2: text "Season two"/);
    assert.match(r.stdout, /sections\/mine\.liquid:1: text "Feel alive"/);
    assert.doesNotMatch(r.stdout, /exist\.liquid:1:/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
