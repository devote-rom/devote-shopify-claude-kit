// deferred-plugins-wait.mjs checks each plugin the layout defers, not only slick.
//
// Exists because on 17 Dec 2026 a theme deferred bootstrap and shopify_common while slick stayed
// synchronous, and the guard stayed silent: it only switched on for a deferred slick tag. Adding a
// deferred slick tag inside a Liquid `if` then switched it on for every plugin at once, and it failed
// on about 40 inline scripts that call plugins the layout still loaded synchronously, or deferred
// only on pages that condition matches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = join("scripts", "qa", "deferred-plugins-wait.mjs");

const layout = (head) => `<html><head>\n${head}\n{{ content_for_header }}\n</head><body>{{ content_for_layout }}</body></html>\n`;
const SLICK_SYNC = `{{ 'slick.min.js' | asset_url | script_tag }}`;
const SLICK_DEFER = `<script src="{{ 'slick.min.js' | asset_url }}" defer></script>`;
const BOOTSTRAP_DEFER = `<script src="{{ 'bootstrap.min.js' | asset_url }}" defer="defer"></script>`;
const COOKIE_DEFER = `<script defer src="{{ 'cookie.js' | asset_url }}"></script>`;
const COMMON_DEFER = `<script src="{{ 'shopify_common.js' | shopify_asset_url }}" defer></script>`;

const ADDRESSES = `<script>\n  new Shopify.CountryProvinceSelector('country', 'province', {});\n</script>\n`;
const MODAL = `<script>\n  $('#size-guide').modal('show');\n</script>\n`;
const COOKIES = `<script>\n  if (!Cookies.get('seen')) Cookies.set('seen', 1);\n</script>\n`;
const CAROUSEL = `<script>\n  $('.range').slick({ dots: true });\n</script>\n`;

function guard(files) {
  const dir = mkdtempSync(join(tmpdir(), "deferred-plugins-"));
  try {
    mkdirSync(join(dir, "scripts", "qa"), { recursive: true });
    cpSync(join(KIT, GUARD), join(dir, GUARD));
    for (const [f, body] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), body);
    }
    const r = spawnSync(process.execPath, [join(dir, GUARD)], { encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a deferred shopify_common fails an unwaited CountryProvinceSelector while slick stays synchronous", () => {
  const r = guard({ "layout/theme.liquid": layout(`${SLICK_SYNC}\n${COMMON_DEFER}`), "templates/customers/addresses.liquid": ADDRESSES });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /templates\/customers\/addresses\.liquid:1: .*shopify_common/);
});

test("a deferred bootstrap fails an unwaited .modal(), and a deferred js.cookie an unwaited Cookies.get", () => {
  const r = guard({
    "layout/theme.liquid": layout(`${SLICK_SYNC}\n${BOOTSTRAP_DEFER}\n${COOKIE_DEFER}`),
    "sections/size-guide.liquid": MODAL,
    "snippets/cookie-bar.liquid": COOKIES,
  });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /sections\/size-guide\.liquid:1: .*bootstrap/);
  assert.match(r.out, /snippets\/cookie-bar\.liquid:1: .*js\.cookie/);
});

test("plugins loaded synchronously are not reported, even when the inline script calls them at once", () => {
  const r = guard({
    "layout/theme.liquid": layout(`${SLICK_SYNC}\n{{ 'bootstrap.min.js' | asset_url | script_tag }}\n{{ 'cookie.js' | asset_url | script_tag }}\n{{ 'shopify_common.js' | shopify_asset_url | script_tag }}`),
    "sections/size-guide.liquid": MODAL,
    "snippets/cookie-bar.liquid": COOKIES,
    "templates/customers/addresses.liquid": ADDRESSES,
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.trim(), "");
});

test("a deferred plugin checks only its own calls: deferred bootstrap does not fail a slick or Cookies call", () => {
  const r = guard({
    "layout/theme.liquid": layout(`${SLICK_SYNC}\n${BOOTSTRAP_DEFER}`),
    "sections/range.liquid": CAROUSEL,
    "snippets/cookie-bar.liquid": COOKIES,
  });
  assert.equal(r.code, 0, r.out + r.err);
});

test("a deferred slick still fails an unwaited .slick(), and a call inside DOMContentLoaded passes", () => {
  const bad = guard({ "layout/theme.liquid": layout(SLICK_DEFER), "sections/range.liquid": CAROUSEL });
  assert.equal(bad.code, 1, bad.out + bad.err);
  assert.match(bad.out, /sections\/range\.liquid:1: .*slick/);
  const ok = guard({
    "layout/theme.liquid": layout(SLICK_DEFER),
    "sections/range.liquid": `<script>\n  document.addEventListener('DOMContentLoaded', function () { $('.range').slick(); });\n</script>\n`,
  });
  assert.equal(ok.code, 0, ok.out + ok.err);
});

test("a plugin deferred inside a Liquid condition and loaded in order in its {% else %} is a warning, not a failure", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{% if template.suffix == 'landing' %}\n  ${SLICK_DEFER}\n{% else %}\n  ${SLICK_SYNC}\n{% endif %}`),
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /WARN .*slick.*Liquid condition/);
  assert.match(r.out, /sections\/range\.liquid:1/);
});

test("a plugin deferred inside a Liquid condition and loaded nowhere else fails: every page that has it has it late", () => {
  const r = guard({
    "layout/theme.liquid": layout(`${SLICK_SYNC}\n{% if template.directory == 'customers' %}\n  ${COMMON_DEFER}\n{% endif %}`),
    "templates/customers/addresses.liquid": ADDRESSES,
  });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /templates\/customers\/addresses\.liquid:1: .*shopify_common/);
});

test("a section that loads the plugin in order itself turns a gated deferred tag into a warning", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{% if template.suffix == 'landing' %}${SLICK_DEFER}{% endif %}`),
    "sections/range.liquid": `<script src="{{ 'slick.min.js' | asset_url }}"></script>\n${CAROUSEL}`,
  });
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /WARN .*slick/);
});

test("another layout that loads the plugin in order does not turn a gated deferred tag into a warning", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{% if template.directory == 'customers' %}${COMMON_DEFER}{% endif %}`),
    "layout/theme.pagefly.liquid": layout(`{{ 'shopify_common.js' | shopify_asset_url | script_tag }}`),
    "templates/customers/addresses.liquid": ADDRESSES,
  });
  assert.equal(r.code, 1, r.out + r.err);
});

test("the same plugin deferred outside any condition fails even if another tag for it is gated", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{% if customer %}${SLICK_DEFER}{% endif %}\n${SLICK_DEFER}`),
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 1, r.out + r.err);
});

test("an unrelated deferred cookie script, a data-defer or data-src attribute switch nothing on", () => {
  const r = guard({
    "layout/theme.liquid": layout(`<script src="{{ 'consent-cookie.js' | asset_url }}" defer></script>\n<script src="{{ 'jquery.cookie.js' | asset_url }}" defer></script>\n<script data-defer src="{{ 'bootstrap.min.js' | asset_url }}"></script>\n<script data-src="{{ 'slick.min.js' | asset_url }}" defer></script>`),
    "snippets/cookie-bar.liquid": COOKIES,
    "sections/size-guide.liquid": MODAL,
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.out.trim(), "");
});

test("js.cookie by any of its file names is recognised when deferred", () => {
  for (const file of ["js.cookie.min.js", "js-cookie.js", "cookie.min.js"]) {
    const r = guard({ "layout/theme.liquid": layout(`<script src="{{ '${file}' | asset_url }}" defer></script>`), "snippets/cookie-bar.liquid": COOKIES });
    assert.equal(r.code, 1, file + ": " + r.out + r.err);
  }
});

test("an async load elsewhere is not a load in order, and an {%- unless -%} counts as a condition", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{%- unless customer -%}\n  ${SLICK_DEFER}\n{%- endunless -%}`),
    "sections/other.liquid": `<script async src="{{ 'slick.min.js' | asset_url }}"></script>\n`,
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /sections\/range\.liquid:1: .*slick/);
});

test("a condition that closes before the tag does not gate it", () => {
  const r = guard({
    "layout/theme.liquid": layout(`{% if customer %}<meta name="x" content="y">{% endif %}\n{% case template %}{% when 'index' %}<link rel="preload">{% endcase %}\n${SLICK_DEFER}\n{{ 'slick.min.js' | asset_url | script_tag }}`),
    "sections/range.liquid": CAROUSEL,
  });
  assert.equal(r.code, 1, r.out + r.err);
});

test("a commented-out deferred tag switches nothing on", () => {
  const r = guard({
    "layout/theme.liquid": layout(`${SLICK_SYNC}\n{% comment %}${COMMON_DEFER}{% endcomment %}`),
    "templates/customers/addresses.liquid": ADDRESSES,
  });
  assert.equal(r.code, 0, r.out + r.err);
});
