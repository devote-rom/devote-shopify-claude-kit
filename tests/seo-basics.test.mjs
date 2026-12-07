// seo-basics.mjs runs on any theme's shape, and finds an Organization or WebSite url built from the
// current page wherever the theme prints its JSON-LD.
//
// Exists because on one older theme (27 Nov 2026) there was no sections/header.liquid and the guard
// crashed with ENOENT on every npm run qa, and because on another (30 Nov 2026) the Organization
// JSON-LD lived in a snippet as `shop.url | append: page.url`: the guard passed and the SEO walk then
// failed "Organization url is not the homepage" on every page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

// An older theme with its head tags in the layout and nothing else for the guard to find.
const LAYOUT = `<html lang="{{ request.locale.iso_code }}">
<head>
<title>{{ page_title }}</title>
<link rel="canonical" href="{{ canonical_url }}">
{%- if page_description == blank -%}{%- assign page_description = shop.description -%}{%- endif -%}
<meta name="description" content="{{ page_description | escape }}">
{%- if request.page_type == 'search' -%}<meta name="robots" content="noindex, follow">{%- endif -%}
<link rel="icon" href="{{ settings.favicon | image_url: width: 32 }}">
</head>
<body>{% section 'header' %}{{ content_for_layout }}</body>
</html>
`;
const HEADER = "<header><a href=\"/\">{{ shop.name }}</a></header>\n";
const ld = (body) => `<script type="application/ld+json">\n${body}\n</script>\n`;

function guard(files) {
  const dir = mkdtempSync(join(tmpdir(), "seo-basics-"));
  try {
    cpSync(join(KIT, "scripts"), join(dir, "scripts"), { recursive: true, filter: (s) => !s.endsWith("-baseline.json") });
    for (const [f, body] of Object.entries({ "layout/theme.liquid": LAYOUT, ...files })) {
      if (body === null) continue;
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), body);
    }
    const r = spawnSync(process.execPath, [join(dir, "scripts", "qa", "seo-basics.mjs")], { encoding: "utf8" });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the clean theme passes", () => {
  const r = guard({ "sections/header.liquid": HEADER });
  assert.equal(r.status, 0, r.out);
});

test("a theme with no sections/header.liquid is checked, not crashed on, and says what it could not look at", () => {
  const r = guard({});
  assert.doesNotMatch(r.out, /ENOENT|at .*seo-basics\.mjs/, r.out);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /not checked: .*sections\/header\.liquid/);
  // Its header group's sections are what the theme draws as the header, and those are checked.
  const grouped = guard({
    "sections/header-group.json": JSON.stringify({ sections: { h: { type: "site-header" } }, order: ["h"] }),
    "sections/site-header.liquid": '<h1 class="visually-hidden">{{ shop.name }}</h1>\n',
  });
  assert.equal(grouped.status, 1, grouped.out);
  assert.match(grouped.out, /sections\/site-header\.liquid: renders an <h1> from sections\/header-group\.json/);
  assert.doesNotMatch(grouped.out, /not checked/);
});

test("an Organization or WebSite url built from the current page fails in any file, in every spelling", () => {
  const org = guard({
    "sections/header.liquid": HEADER,
    "snippets/structured-data-header.liquid": ld(`{
  "@context": "http://schema.org",
  "@type": "Organization",
  "name": {{ shop.name | json }},
  "url": {{ shop.url | append: page.url | json }}
}`),
  });
  assert.equal(org.status, 1, org.out);
  assert.match(org.out, /snippets\/structured-data-header\.liquid: Organization url must be the shop's home \(shop\.url\), not the current page/);

  const site = guard({
    "sections/header.liquid": HEADER,
    "layout/theme.liquid": LAYOUT.replace("</head>", ld(`{ "@context": "https://schema.org", "@type": "WebSite", "url": "{{ shop.url }}{{ request.path }}" }`) + "</head>"),
  });
  assert.equal(site.status, 1, site.out);
  assert.match(site.out, /layout\/theme\.liquid: WebSite url must be the shop's home \(shop\.url\), not the current page/);

  const canonical = guard({ "sections/header.liquid": HEADER, "snippets/org.liquid": ld(`{"@type":"Organization","url":{{ canonical_url | json }}}`) });
  assert.match(canonical.out, /snippets\/org\.liquid: Organization url/, canonical.out);

  // Horizon's spelling, in its header: the same problem line as before, so brand baselines still match.
  const horizon = guard({ "sections/header.liquid": HEADER + ld(`{
  "@context": "http://schema.org",
  "@type": "Organization",
  "name": {{ shop.name | json }},
  {% if settings.logo %}"logo": {{ settings.logo | image_url: width: 500 | prepend: "https:" | json }},{% endif %}
  "url": {{ request.origin | append: page.url | json }}
}`) });
  assert.match(horizon.out, /^  sections\/header\.liquid: Organization url must be the shop's home \(shop\.url\), not the current page$/m, horizon.out);
});

test("the shop's own url passes, and so do other objects' urls and a block printed on the homepage only", () => {
  const r = guard({
    "sections/header.liquid": HEADER,
    "snippets/org.liquid": ld(`{ "@type": "Organization", "url": {{ shop.url | json }}, "logo": { "@type": "ImageObject", "url": {{ settings.logo | image_url: width: 500 | json }} } }`),
    "snippets/article.liquid": ld(`{
  "@type": "Article",
  "url": {{ canonical_url | json }},
  "mainEntityOfPage": {{ request.origin | append: page.url | json }},
  "publisher": { "@type": "Organization", "name": {{ shop.name | json }}, "url": {{ shop.url | json }} }
}`),
    "snippets/home-only.liquid": `{%- if request.page_type == 'index' -%}\n${ld(`{ "@type": "WebSite", "url": {{ shop.url | append: page.url | json }} }`)}{%- endif -%}\n`,
    "snippets/home-template.liquid": `{% if template.name == 'index' %}{% if settings.show_org %}\n${ld(`{ "@type": "Organization", "url": {{ canonical_url | json }} }`)}{% endif %}{% endif %}\n`,
  });
  assert.equal(r.status, 0, r.out);
});

// Broadcast keeps its head tags in snippets/head.liquid, rendered from the layout: the title from a
// captured variable, and the description fallback as the last branch of an if/elsif/else. A clean
// Broadcast theme failed five points, each named as snippets/meta-tags.liquid, a file it does not have.
const BROADCAST_LAYOUT = `<!doctype html>
<html class="no-js" lang="{{ request.locale.iso_code }}">
  <head>
    {%- render 'head' -%}
    {%- if request.page_type == 'search' -%}
      <meta name="robots" content="noindex, follow">
    {%- endif -%}
    {{ content_for_header }}
  </head>
  <body>{% sections 'header-group' %}{{ content_for_layout }}</body>
</html>
`;
const HEAD_TITLE = `{% capture seo_title %}
    {% assign title_content = page_title %}
    {% if template == 'password' %}
      {% assign title_content = shop.name %}
    {%- endif -%}
    {{ title_content }}
    {% unless page_title contains shop.name %}
      &ndash; {{ shop.name }}
    {% endunless %}
  {% endcapture %}

<title>{{ seo_title }}</title>
`;
const HEAD_DESCRIPTION = `{% if page_description %}
  <meta name="description" content="{{ page_description | escape }}">

  {% elsif template contains 'product' %}
  {% if product.description != blank %}
    <meta name="description" content="{{ product.description | strip_html | truncate: 160 }}">
  {% else %}
    <meta name="description" content="{{ product.title | escape }}">
  {% endif %}

{% elsif template contains 'collection' %}
  <meta name="description" content="{{ collection.title | escape }}">

{% else %}
  <meta name="description" content="{{ shop.description | escape }}">
{% endif %}
`;
const HEAD_TOP = `<meta charset="UTF-8">
<link rel="canonical" href="{{ canonical_url }}">

{% if settings.favicon %}
  <link rel="icon" type="image/png" href="{{ settings.favicon | image_url: width: 32, height: 32 }}">
{% endif %}
`;
const broadcast = (head, layout = BROADCAST_LAYOUT) => guard({ "layout/theme.liquid": layout, "snippets/head.liquid": head });

test("a Broadcast theme with its head tags in snippets/head.liquid passes", () => {
  const r = broadcast(HEAD_TOP + HEAD_TITLE + HEAD_DESCRIPTION + "{% render 'social-meta' %}\n");
  assert.equal(r.status, 0, r.out);
});

test("a Broadcast theme still fails each head tag it really lacks, named in snippets/head.liquid", () => {
  // No else: a page with no description of its own gets none.
  const noFallback = broadcast(HEAD_TOP + HEAD_TITLE + `{% if page_description %}\n  <meta name="description" content="{{ page_description | escape }}">\n{% endif %}\n`);
  assert.equal(noFallback.status, 1, noFallback.out);
  assert.match(noFallback.out, /^  snippets\/head\.liquid: pages with no description of their own need a fallback description$/m);
  // The else belongs to an if nested in a branch, not to the page_description one.
  const nestedElse = broadcast(HEAD_TOP + HEAD_TITLE + `{% if page_description %}\n  <meta name="description" content="{{ page_description | escape }}">\n  {% if x %}<p>a</p>{% else %}<meta name="description" content="{{ shop.description }}">{% endif %}\n{% endif %}\n`);
  assert.match(nestedElse.out, /snippets\/head\.liquid: pages with no description of their own need a fallback description/, nestedElse.out);
  // The captured title never prints page_title.
  const shopTitle = broadcast(HEAD_TOP + `{% capture seo_title %}{{ shop.name }}{% endcapture %}\n<title>{{ seo_title }}</title>\n` + HEAD_DESCRIPTION);
  assert.equal(shopTitle.status, 1, shopTitle.out);
  assert.match(shopTitle.out, /^  snippets\/head\.liquid: <title> must render page_title$/m);
  assert.doesNotMatch(shopTitle.out, /fallback description|canonical/);
});

test("a theme with no title or canonical anywhere fails, head snippet or not", () => {
  const bare = HEAD_DESCRIPTION + '<link rel="icon" href="{{ settings.favicon | image_url: width: 32 }}">\n';
  const r = broadcast(bare);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /snippets\/head\.liquid: <title> must render page_title/);
  assert.match(r.out, /snippets\/head\.liquid: <link rel="canonical"> must render canonical_url/);
  // A snippets/head.liquid the layout never renders puts nothing on the page.
  const unrendered = broadcast(HEAD_TOP + HEAD_TITLE + HEAD_DESCRIPTION, BROADCAST_LAYOUT.replace("{%- render 'head' -%}", ""));
  assert.equal(unrendered.status, 1, unrendered.out);
  assert.match(unrendered.out, /<title> must render page_title/);
  assert.match(unrendered.out, /<link rel="canonical"> must render canonical_url/);
  assert.match(unrendered.out, /no <meta name="description">/);
  // An older theme with its head in the layout and no title or canonical: the same lines as before.
  const layoutOnly = guard({ "sections/header.liquid": HEADER, "layout/theme.liquid": LAYOUT.replace(/<title>.*\n/, "").replace(/<link rel="canonical".*\n/, "") });
  assert.equal(layoutOnly.status, 1, layoutOnly.out);
  assert.match(layoutOnly.out, /^  snippets\/meta-tags\.liquid: <title> must render page_title$/m);
  assert.match(layoutOnly.out, /^  snippets\/meta-tags\.liquid: <link rel="canonical"> must render canonical_url$/m);
});

test("a title variable passes only when the title really prints page_title", () => {
  const withTitle = (title) => broadcast(HEAD_TOP + title + HEAD_DESCRIPTION);
  const fails = (title, why) => {
    const r = withTitle(title);
    assert.equal(r.status, 1, `${why}: ${r.out}`);
    assert.match(r.out, /snippets\/head\.liquid: <title> must render page_title/, why);
  };
  fails("{% capture t %}{% if page_title == blank %}x{% endif %}{{ shop.name }}{% endcapture %}<title>{{ t }}</title>\n", "page_title only tested, never printed");
  fails("{% assign t = page_title %}{% assign t = shop.name %}<title>{{ t }}</title>\n", "reassigned before the title");
  fails("{% capture t %}{{ page_title }}{% endcapture %}{% capture t %}{{ shop.name }}{% endcapture %}<title>{{ t }}</title>\n", "captured again before the title");
  fails("{% assign t = page_title %}{% capture t %}{{ shop.name }}{% endcapture %}<title>{{ t }}</title>\n", "captured over the assign");
  for (const ok of [
    "{% capture t %}{{ page_title }} - {{ shop.name }}{% endcapture %}<title>{{ t }}</title>\n",
    "{%- capture t -%}{%- if x -%}{{ y }}{%- else -%}{{- page_title -}}{%- endif -%}{%- endcapture -%}<title>{{ t | strip }}</title>\n",
    "{% assign t = shop.name %}{% assign t = page_title | escape %}<title>{{ t }}</title>\n",
  ]) assert.equal(withTitle(ok).status, 0, ok);
});

test("a description fallback in an else passes only when it prints a description of its own", () => {
  const withElse = (fallback) => broadcast(HEAD_TOP + HEAD_TITLE + `{% if page_description %}\n  <meta name="description" content="{{ page_description | escape }}">\n${fallback}{% endif %}\n`);
  const fails = (fallback, why) => {
    const r = withElse(fallback);
    assert.equal(r.status, 1, `${why}: ${r.out}`);
    assert.match(r.out, /snippets\/head\.liquid: pages with no description of their own need a fallback description/, why);
  };
  fails('{% else %}\n  <meta name="description" content="">\n', "an empty content");
  fails('{% else %}\n  <meta name="description" content="  {{ page_description | escape }}  ">\n', "the same blank page_description again");
  fails('{% for i in list %}{% else %}<meta name="description" content="{{ shop.description }}">{% endfor %}\n', "an else of a for inside the if");
  fails('{% unless a %}{% else %}<meta name="description" content="{{ shop.description }}">{% endunless %}\n', "an else of an unless inside the if");
  fails('{% else %}\n  <meta name="robots" content="{{ shop.description }}">\n', "no description meta in the else");
  for (const ok of [
    '{% else %}\n  <meta name="description" content="{{ shop.description | escape }}">\n',
    '{% else %}\n  <meta content="{{ shop.description | escape }}" name="description">\n',
    '{% else %}{% for i in list %}{% else %}{% endfor %}\n  <meta name="description" content="{{ page_description | default: shop.description | escape }}">\n',
  ]) assert.equal(withElse(ok).status, 0, ok);
});

test("a baseline written before snippets/head.liquid was read still matches; a head render inside a comment does not count", () => {
  const noSearch = BROADCAST_LAYOUT.replace(/\{%- if request\.page_type == 'search' -%\}[\s\S]*?\{%- endif -%\}\n/, "");
  const head = HEAD_TOP + HEAD_TITLE + HEAD_DESCRIPTION;
  const old = JSON.stringify(["snippets/meta-tags.liquid: search result pages need <meta name=\"robots\" content=\"noindex, follow\">"]);
  const known = guard({ "layout/theme.liquid": noSearch, "snippets/head.liquid": head, "scripts/qa/seo-basics-baseline.json": old });
  assert.equal(known.status, 0, known.out);
  assert.match(known.out, /known \(in baseline\): snippets\/head\.liquid: search result pages need/);
  const fresh = guard({ "layout/theme.liquid": noSearch, "snippets/head.liquid": head });
  assert.equal(fresh.status, 1, fresh.out);
  assert.match(fresh.out, /^  snippets\/head\.liquid: search result pages need/m);

  for (const commented of ["{% comment %}{% render 'head' %}{% endcomment %}", "{% # render 'head' %}"]) {
    const r = broadcast(head, BROADCAST_LAYOUT.replace("{%- render 'head' -%}", commented));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /<title> must render page_title/);
    assert.doesNotMatch(r.out, /snippets\/head\.liquid/);
  }
});

test("a commented-out block and an elsif for the homepage pass; an if that lets other pages in still fails", () => {
  const bad = ld(`{ "@type": "Organization", "url": {{ shop.url | append: page.url | json }} }`);
  const quiet = guard({
    "sections/header.liquid": HEADER,
    "snippets/old.liquid": "{% comment %}\n" + bad + "{% endcomment %}\n",
    "snippets/elsif.liquid": "{% if request.page_type == 'product' %}<p>x</p>{% elsif template.name == 'index' %}\n" + bad + "{% endif %}\n",
  });
  assert.equal(quiet.status, 0, quiet.out);

  const either = guard({ "sections/header.liquid": HEADER, "snippets/either.liquid": "{% if template == 'index' or template == 'page' %}\n" + bad + "{% endif %}\n" });
  assert.equal(either.status, 1, either.out);
  assert.match(either.out, /snippets\/either\.liquid: Organization url/);

  const notHome = guard({ "sections/header.liquid": HEADER, "snippets/else.liquid": "{% if template.name == 'index' %}<p>x</p>{% elsif settings.org %}\n" + bad + "{% endif %}\n" });
  assert.equal(notHome.status, 1, notHome.out);
});
