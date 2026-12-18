// A full deploy with the check ledger, end to end: the real deploy.mjs against a fake Shopify CLI and
// walk scripts that only log the pages they were given. Pages that passed and did not change are
// skipped and listed as skipped, never shown as a new pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FAKE_CLI = `
const { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync } = require("node:fs");
const { dirname, join, relative } = require("node:path");
const a = process.argv.slice(2);
const opt = (n) => a[a.indexOf(n) + 1];
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const rel = (root, f) => relative(root, f).split("\\\\").join("/");
if (a[0] === "theme" && a[1] === "list") { console.log(JSON.stringify([{ id: 1, role: "live" }])); process.exit(0); }
if (a[0] === "theme" && a[1] === "pull") {
  appendFileSync(process.env.FAKE_PULLS, opt("--theme") + "\\n");
  const only = a.flatMap((x, i) => (x === "--only" ? [a[i + 1]] : []));
  const re = only.map((g) => new RegExp("^" + g.replace(/[.]/g, "\\\\.").replace(/\\*/g, "[^/]*") + "$"));
  const src = opt("--theme") === "1" ? process.env.FAKE_LIVE : process.env.FAKE_THEME, dest = opt("--path");
  for (const f of walk(src)) { const r = rel(src, f); if (re.some((x) => x.test(r))) { mkdirSync(dirname(join(dest, r)), { recursive: true }); cpSync(f, join(dest, r)); } }
  process.exit(0);
}
if (a[0] === "theme" && a[1] === "push") {
  const from = a.includes("--path") ? opt("--path") : process.cwd();
  const code = !a.includes("--path");
  const sent = walk(from).map((f) => rel(from, f)).filter((r) => !code || /^(sections|snippets|blocks|layout|assets)\\//.test(r) && !r.endsWith(".json"));
  for (const r of sent) { mkdirSync(dirname(join(process.env.FAKE_THEME, r)), { recursive: true }); cpSync(join(from, r), join(process.env.FAKE_THEME, r)); }
  console.log(JSON.stringify({ theme: { errors: {} } }));
  process.exit(0);
}
console.error("fake shopify: not handled: " + a.join(" "));
process.exit(1);
`;

const WALK_STUB = (real) => `${real ? `export * from "./${real}";\n` : ""}import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { isMain } from "../platform.mjs";
if (isMain(import.meta.url)) {
  appendFileSync(process.env.WALK_LOG, JSON.stringify({ walk: basename(process.argv[1], ".mjs"), pages: Object.fromEntries(Object.entries(process.env).filter(([k]) => /_PAGES$/.test(k))), preview: process.env.PREVIEW_URL || "", live: process.env.LIVE_URL || "", cookie: process.env.PREVIEW_COOKIE || "", prelaunch: process.env.PRELAUNCH || "" }) + "\\n");
  if (process.env.PENDING_SHOTS && basename(process.argv[1]) === "visual-walk.mjs") {
    mkdirSync("parity/visual", { recursive: true });
    writeFileSync("parity/visual/pending.json", JSON.stringify({ at: "test", shots: process.env.PENDING_SHOTS.split(",") }));
    process.exit(2);
  }
  process.exit(Number(process.env["FAIL_" + basename(process.argv[1], ".mjs").replace(/-/g, "_").toUpperCase()] || 0));
}
`;

const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const editorHash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

const THEME = {
  "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
  "sections/specs.liquid": "<div>specs</div>",
  "sections/rich-text.liquid": "<div>{{ section.settings.text }}</div>",
  "templates/index.json": '{"sections":{"t":{"type":"rich-text"}},"order":["t"]}',
  "templates/product.json": '{"sections":{"s":{"type":"specs"}},"order":["s"]}',
  "templates/page.about.json": '{"sections":{"t":{"type":"rich-text"}},"order":["t"]}',
  "locales/en.default.json": '{ "general": { "close": "Close" } }',
};
const EDITOR = Object.keys(THEME).filter((f) => /^(templates|locales)\//.test(f) && f.endsWith(".json"));
const PAGE_WALKS = ["seo-walk", "a11y-walk", "widths-walk", "browsers-walk", "visual-walk", "live-compare-walk", "speed-walk"];

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "deploy-ledger-"));
  const repo = join(dir, "repo"), theme = join(dir, "theme"), live = join(dir, "live"), bin = join(dir, "bin");
  const walks = join(dir, "walks.log"), pulls = join(dir, "pulls.log");
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const qa = join(repo, "scripts", "qa");
  const scripts = readdirSync(join(repo, "scripts"), { recursive: true }).filter((f) => f.endsWith(".mjs")).map((f) => readFileSync(join(repo, "scripts", f), "utf8")).join("\n");
  for (const f of readdirSync(qa).filter((f) => f.endsWith("-walk.mjs"))) {
    const imported = scripts.split("\n").some((l) => /^\s*(import|export)\b|\bimport\(/.test(l) && l.includes(`/${f}"`));
    const real = imported ? f.replace(/\.mjs$/, ".real.mjs") : null;
    if (real) renameSync(join(qa, f), join(qa, real));
    writeFileSync(join(qa, f), WALK_STUB(real));
  }
  put(repo, { "scripts/qa/run-all.mjs": "", "scripts/qa/find-state-pages.mjs": "", "tests/ok.test.mjs": 'import { test } from "node:test";\ntest("ok", () => {});\n' });
  const runJs = join(bin, "node_modules", "@shopify", "cli", "bin", "run.js");
  put(bin, { [join("node_modules", "@shopify", "cli", "bin", "run.js")]: FAKE_CLI });
  writeFileSync(join(bin, "shopify"), `#!/bin/sh\nexec "${process.execPath}" "${runJs}" "$@"\n`);
  chmodSync(join(bin, "shopify"), 0o755);
  writeFileSync(join(bin, "shopify.cmd"), `@"${process.execPath}" "%~dp0node_modules\\@shopify\\cli\\bin\\run.js" %*\r\n`);
  writeFileSync(walks, ""); writeFileSync(pulls, "");
  const env = { ...process.env, FAKE_THEME: theme, FAKE_LIVE: live, FAKE_PULLS: pulls, WALK_LOG: walks, PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  for (const k of ["Path", "SKIP_QA", "NODE_TEST_CONTEXT", "STOREFRONT_PASSWORD", "RUNS", "SEO_PAGES", "A11Y_PAGES", "WIDTH_PAGES", "BUTTON_PAGES", "BROWSERS_PAGES", "BROWSERS_ENGINES", "VISUAL_PAGES", "LIVE_PAGES", "SPEED_PAGES", "FORMS_PAGES"]) delete env[k];
  put(live, THEME);
  put(theme, THEME);
  put(repo, {
    ...THEME,
    "design/seo-pages.json": JSON.stringify({ brand: "Acme", pages: ["/", "/products/tee", "/pages/contact"] }),
    "design/state-pages.json": JSON.stringify({ pages: [] }),
    ".shopifyignore": "templates/*.json\nconfig/settings_data.json\nsections/*.json\nlocales/*.json\n",
  });
  writeFileSync(join(repo, ".editor-baseline.json"), JSON.stringify({ 2: Object.fromEntries(EDITOR.map((f) => [f, editorHash(THEME[f])])) }));
  const deploy = (extraEnv = {}, ...flags) => {
    writeFileSync(walks, ""); writeFileSync(pulls, "");
    const stamp = spawnSync(process.execPath, ["--input-type=module", "-e", `import { codeHash } from ${JSON.stringify(pathToFileURL(join(repo, "scripts", "review-stamp.mjs")).href)}; console.log(codeHash())`], { cwd: repo, encoding: "utf8" });
    writeFileSync(join(repo, ".review-stamp.json"), JSON.stringify({ hash: stamp.stdout.trim(), at: "test", code: "c.md", security: "s.md" }));
    return spawnSync(process.execPath, [join(repo, "scripts", "deploy.mjs"), "--store", "acme.myshopify.com", "--theme", "2", "--domain", "acme.invalid", "--first-sync", ...flags], { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8" });
  };
  const walked = () => readFileSync(walks, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const ran = (name) => walked().find((w) => w.walk === name);
  const pass = () => (existsSync(join(repo, ".qa-pass.json")) ? JSON.parse(readFileSync(join(repo, ".qa-pass.json"), "utf8")) : null);
  const ledger = () => JSON.parse(readFileSync(join(repo, "design", "check-ledger.json"), "utf8"));
  return { dir, repo, live, deploy, walked, ran, pass, ledger };
}

test("a full deploy records every page that passed; the next skips them, says so, and the QA pass lists them", () => {
  const { dir, deploy, walked, ran, pass, ledger } = setup();
  try {
    const first = deploy();
    assert.equal(first.status, 0, first.stdout + first.stderr);
    for (const w of PAGE_WALKS) assert.deepEqual(ran(w)?.pages, {}, `${w} ran on its own page list`);
    assert.match(first.stdout, /no pass on record/);
    assert.match(first.stdout, /all passed/);
    assert.match(first.stdout, /Commit design\/check-ledger\.json/);
    assert.deepEqual(Object.keys(ledger().passes["a11y-walk"]).sort(), ["/", "/pages/contact", "/products/tee"]);
    assert.deepEqual(Object.keys(ledger().passes["speed-walk"]).sort(), ["/", "/products/tee"]);
    assert.equal(ledger().passes["a11y-walk"]["/"].theme, "2");
    assert.equal(pass().skipped, undefined);

    const again = deploy();
    assert.equal(again.status, 0, again.stdout + again.stderr);
    for (const w of PAGE_WALKS) assert.equal(ran(w), undefined, `${w} did not run`);
    for (const w of ["carryover-walk", "forms-walk", "journeys-walk"]) assert.ok(ran(w), `${w} is never skipped`);
    assert.match(again.stdout, /accessibility: SKIPPED on every page/);
    assert.match(again.stdout, /\/products\/tee\s+SKIPPED \(unchanged since accessibility pass on \d{4}-\d{2}-\d{2}, theme 2\)/);
    assert.doesNotMatch(again.stdout, /all passed/);
    assert.match(again.stdout, /SKIPPED as unchanged since their last pass/);
    const skipped = pass().skipped;
    assert.ok(skipped.some((s) => s.walk === "accessibility" && s.page === "/products/tee" && s.theme === "2"), JSON.stringify(skipped));
    assert.ok(skipped.some((s) => s.walk === "speed" && s.page === "/"), JSON.stringify(skipped));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a change to one template's section walks only that template's pages; a shared change walks them all", () => {
  const { dir, repo, deploy, ran } = setup();
  try {
    assert.equal(deploy().status, 0);
    put(repo, { "sections/specs.liquid": "<div>specs, now longer</div>" });
    const one = deploy();
    assert.equal(one.status, 0, one.stdout + one.stderr);
    assert.deepEqual(ran("a11y-walk").pages, { A11Y_PAGES: "/products/tee" });
    assert.deepEqual(ran("visual-walk").pages, { VISUAL_PAGES: "/products/tee" });
    assert.deepEqual(ran("widths-walk").pages, { WIDTH_PAGES: "/products/tee" });
    assert.deepEqual(ran("live-compare-walk").pages, { LIVE_PAGES: "/products/tee" });
    assert.deepEqual(ran("speed-walk").pages, { SPEED_PAGES: "/products/tee" });
    assert.deepEqual(ran("seo-walk").pages, {}, "SEO compares pages with each other, so it runs on all of them or none");
    assert.match(one.stdout, /sections\/specs\.liquid changed/);
    assert.match(one.stdout, /\/pages\/contact\s+SKIPPED \(unchanged since accessibility pass on/);

    put(repo, { "layout/theme.liquid": "<html lang=\"en\">{{ content_for_layout }}</html>" });
    const all = deploy();
    assert.equal(all.status, 0, all.stdout + all.stderr);
    for (const w of PAGE_WALKS) assert.deepEqual(ran(w)?.pages, {}, `${w} on every page`);
    assert.match(all.stdout, /layout\/theme\.liquid changed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--recheck-all ignores the ledger; a failed walk records nothing for its pages", () => {
  const { dir, repo, deploy, ran, ledger, pass } = setup();
  try {
    assert.equal(deploy().status, 0);
    const all = deploy({}, "--recheck-all");
    assert.equal(all.status, 0, all.stdout + all.stderr);
    for (const w of PAGE_WALKS) assert.deepEqual(ran(w)?.pages, {}, `${w} on every page`);
    assert.match(all.stdout, /--recheck-all/);
    assert.equal(pass().skipped, undefined);

    put(repo, { "sections/specs.liquid": "<div>specs v2</div>" });
    const failed = deploy({ FAIL_A11Y_WALK: "1" });
    assert.equal(failed.status, 1, failed.stdout + failed.stderr);
    assert.ok(ran("visual-walk"), "the other walks still ran");
    const before = ledger().passes["a11y-walk"]["/products/tee"].own;
    assert.equal(ledger().passes["visual-walk"]["/products/tee"].own !== before, true, "visual recorded its new pass");
    const retry = deploy();
    assert.equal(retry.status, 0, retry.stdout + retry.stderr);
    assert.deepEqual(ran("a11y-walk").pages, { A11Y_PAGES: "/products/tee" }, "accessibility reruns the page it failed on");
    assert.equal(ran("visual-walk"), undefined, "visual passed it already");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a live theme change reruns the walks that compare with live, and only those", () => {
  const { dir, live, deploy, ran } = setup();
  try {
    assert.equal(deploy().status, 0);
    put(live, { "sections/specs.liquid": "<div>specs, changed on live</div>" });
    const r = deploy();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(ran("live-compare-walk").pages, { LIVE_PAGES: "/products/tee" });
    assert.deepEqual(ran("speed-walk").pages, { SPEED_PAGES: "/products/tee" });
    assert.equal(ran("a11y-walk"), undefined);
    assert.match(r.stdout, /on the live theme/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("changed pictures waiting for a person keep their page in the visual walk until they are looked at", () => {
  const { dir, repo, deploy, ran, ledger } = setup();
  try {
    assert.equal(deploy().status, 0);
    put(repo, { "sections/specs.liquid": "<div>specs, new layout</div>" });
    const changed = deploy({ PENDING_SHOTS: "products-tee@390" });
    assert.equal(changed.status, 0, changed.stdout + changed.stderr);
    assert.equal(ledger().passes["visual-walk"]["/products/tee"], undefined, "a page with changed pictures has no visual pass");
    assert.ok(ledger().passes["a11y-walk"]["/products/tee"], "the other walks still record it");
    const next = deploy({ PENDING_SHOTS: "products-tee@390" });
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.deepEqual(ran("visual-walk").pages, { VISUAL_PAGES: "/products/tee" });
    assert.equal(ran("a11y-walk"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A store open to logged-in customers only: every page walk exits 3 (scripts/qa/login-only.mjs).
const LOGIN_ONLY = Object.fromEntries(PAGE_WALKS.map((w) => [`FAIL_${w.replace(/-/g, "_").toUpperCase()}`, "3"]));

test("walks that find the store login-only are NOT CHECKED, never passed, recorded nowhere, and do not fail the deploy", () => {
  const { dir, repo, deploy, pass, ledger } = setup();
  try {
    const r = deploy(LOGIN_ONLY);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: SEO, accessibility, widths, Safari, Firefox and phones, visual, live comparison and speed, because the store is login-only/);
    assert.match(r.stdout, /QA, code review, security review, carry-over, forms and journeys all passed\./);
    assert.doesNotMatch(r.stdout, /(SEO|accessibility|speed)[^\n]*all passed/);
    assert.doesNotMatch(r.stdout, /Not ready to hand over/);
    assert.ok(pass().notRun.includes("accessibility (the store is login-only)"), JSON.stringify(pass().notRun));
    assert.equal(pass().notRun.filter((n) => /login-only/.test(n)).length, PAGE_WALKS.length);
    assert.ok(!existsSync(join(repo, "design", "check-ledger.json")) || !ledger().passes?.["a11y-walk"], "a walk that could not check records no pass");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("login-only walks with no walk that opens live confirming it count as failed: the preview may be the gate", () => {
  const { dir, deploy, pass } = setup();
  try {
    const r = deploy({ ...LOGIN_ONLY, FAIL_LIVE_COMPARE_WALK: "0", FAIL_SPEED_WALK: "0" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /no walk that opens live \(carry-over, forms, live comparison, journeys, speed\) ran and confirmed/);
    assert.match(r.stdout, /but SEO and accessibility and widths .* failed\. Not ready to hand over/);
    assert.equal(pass(), null, "no QA pass");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a login-only store still fails the deploy on a walk that really failed, and says which were not checkable", () => {
  const { dir, deploy, pass } = setup();
  try {
    const r = deploy({ ...LOGIN_ONLY, FAIL_FORMS_WALK: "1" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /but forms failed\. Not ready to hand over/);
    assert.match(r.stdout, /NOT CHECKED: SEO, .* because the store is login-only/);
    assert.equal(pass(), null, "no QA pass");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("forms and carry-over that find the store login-only are NOT CHECKED with the rest, and the deploy passes", () => {
  const { dir, deploy, pass } = setup();
  try {
    const r = deploy({ ...LOGIN_ONLY, FAIL_CARRYOVER_WALK: "3", FAIL_FORMS_WALK: "3" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: carry-over, forms, SEO, accessibility, widths, Safari, Firefox and phones, visual, live comparison and speed, because the store is login-only/);
    assert.match(r.stdout, /QA, code review, security review and journeys all passed\./);
    assert.doesNotMatch(r.stdout, /Not ready to hand over/);
    for (const w of ["carry-over", "forms"]) assert.ok(pass().notRun.includes(`${w} (the store is login-only)`), JSON.stringify(pass().notRun));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("journeys finding the store login-only is NOT CHECKED and confirmation enough: it only says so when live sent guests to login too", () => {
  const { dir, deploy, pass } = setup();
  try {
    const r = deploy({ FAIL_JOURNEYS_WALK: "3" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: journeys, because the store is login-only/);
    assert.doesNotMatch(r.stdout, /journeys all passed/);
    assert.ok(pass().notRun.includes("journeys (the store is login-only)"), JSON.stringify(pass().notRun));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("forms or carry-over finding the store login-only is confirmation enough: both only say so when live sent them to login", () => {
  const { dir, deploy, pass } = setup();
  try {
    const r = deploy({ FAIL_FORMS_WALK: "3" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: forms, because the store is login-only/);
    assert.ok(pass().notRun.includes("forms (the store is login-only)"), JSON.stringify(pass().notRun));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A store with no custom domain yet: --domain is its own myshopify.com address, behind the storefront
// password. fetch is faked in deploy.mjs (NODE_OPTIONS --import), as Shopify answered on a real one:
// / sends a guest to /password; once a custom domain is set, / redirects to it.
const OWN_FETCH = (movedTo) => `
const real = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== "acme.myshopify.com") return real(url, opts);
  const res = (o) => { const r = new Response(o.body ?? "", { status: o.status || 200, headers: { "powered-by": "Shopify", ...o.headers } }); const sc = o.setCookie || []; r.headers.getSetCookie = () => sc; return r; };
  ${movedTo ? `return res({ status: 301, headers: { location: "https://${movedTo}" + u.pathname } });` : ""}
  const open = /unlocked=1/.test(String(opts.headers?.cookie || ""));
  if (u.pathname === "/password" && opts.method === "POST") return res({ status: 302, headers: { location: "/" }, setCookie: ["unlocked=1; path=/"] });
  if (u.pathname === "/password") return res({ body: '<input name="authenticity_token" value="t">', setCookie: ["_shopify_s=a; path=/"] });
  if (!open) return res({ status: 302, headers: { location: "https://acme.myshopify.com/password" } });
  return res({ body: "<html></html>" });
};
`;

function ownAddressDeploy(movedTo, extraEnv = {}) {
  const { dir, deploy, ran } = setup();
  const preload = join(dir, "own-fetch.mjs");
  writeFileSync(preload, OWN_FETCH(movedTo));
  const r = deploy({ NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, ...extraEnv }, "--domain", "acme.myshopify.com");
  return { dir, r, ran };
}

test("own myshopify address behind the password: the walks open the preview there with the password cookie", () => {
  const { dir, r, ran } = ownAddressDeploy(null, { STOREFRONT_PASSWORD: "pw" });
  try {
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /with the storefront password, because acme\.myshopify\.com has no custom domain yet/);
    const a11y = ran("a11y-walk");
    assert.equal(a11y.preview, "https://acme.myshopify.com/?preview_theme_id=2");
    assert.match(a11y.cookie, /unlocked=1/);
    assert.equal(a11y.prelaunch, "1");
    assert.equal(ran("forms-walk").live, "https://acme.myshopify.com/");
    assert.equal(ran("live-compare-walk"), undefined);
    assert.match(r.stdout, /Review link: https:\/\/acme\.myshopify\.com\/\?preview_theme_id=2/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("own myshopify address behind the password, no password: NOT CHECKED, no walk runs", () => {
  const { dir, r, ran } = ownAddressDeploy(null);
  try {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: acme\.myshopify\.com has no custom domain yet.*storefront password/);
    assert.equal(ran("a11y-walk"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("own myshopify address that now redirects to a custom domain: NOT CHECKED until --domain names it", () => {
  const { dir, r, ran } = ownAddressDeploy("www.something.com.au", { STOREFRONT_PASSWORD: "pw" });
  try {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED: acme\.myshopify\.com now redirects to www\.something\.com\.au.*--domain www\.something\.com\.au/);
    assert.equal(ran("a11y-walk"), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
