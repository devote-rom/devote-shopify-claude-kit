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
