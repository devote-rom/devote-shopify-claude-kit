// deploy --scoped end to end: the real deploy.mjs against a fake Shopify CLI (preview, live and the
// Admin API catalogue) and walk scripts that only log the pages they were given.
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
const { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } = require("node:fs");
const { dirname, join, relative } = require("node:path");
const a = process.argv.slice(2);
const opt = (n) => a[a.indexOf(n) + 1];
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const rel = (root, f) => relative(root, f).split("\\\\").join("/");
if (a[0] === "theme" && a[1] === "list") { console.log(JSON.stringify([{ id: 1, role: "live" }])); process.exit(0); }
if (a[0] === "theme" && a[1] === "pull") {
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
  appendFileSync(process.env.FAKE_LOG, JSON.stringify(sent) + "\\n");
  console.log(JSON.stringify({ theme: { errors: {} } }));
  process.exit(0);
}
if (a[0] === "store" && a[1] === "execute" && process.env.FAKE_ADMIN) {
  const field = opt("--query").match(/\\{\\s*(\\w+)\\(/)[1];
  const nodes = JSON.parse(readFileSync(process.env.FAKE_ADMIN, "utf8"))[field] || [];
  console.log(JSON.stringify({ data: { [field]: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } }));
  process.exit(0);
}
console.error("fake shopify: not handled: " + a.join(" "));
process.exit(1);
`;

const WALK_STUB = (real) => `${real ? `export * from "./${real}";\n` : ""}import { appendFileSync } from "node:fs";
import { basename } from "node:path";
import { isMain } from "../platform.mjs";
if (isMain(import.meta.url)) {
  appendFileSync(process.env.WALK_LOG, JSON.stringify({ walk: basename(process.argv[1], ".mjs"), pages: Object.fromEntries(Object.entries(process.env).filter(([k]) => /_PAGES$/.test(k))) }) + "\\n");
  process.exit(0);
}
`;

const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const editorHash = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

const THEME = {
  "layout/theme.liquid": "<html>{{ content_for_layout }}</html>",
  "sections/specs.liquid": "<div>specs</div>",
  "sections/rich-text.liquid": "<div>{{ section.settings.text }}</div>",
  "templates/index.json": '{"sections":{},"order":[]}',
  "templates/product.json": '{"sections":{"s":{"type":"specs"}},"order":["s"]}',
  "templates/page.about.json": '{"sections":{"t":{"type":"rich-text"}},"order":["t"]}',
  "locales/en.default.json": '{ "general": { "close": "Close" } }',
};
const EDITOR = Object.keys(THEME).filter((f) => /^(templates|locales)\//.test(f) && f.endsWith(".json"));

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "deploy-scoped-"));
  const repo = join(dir, "repo"), theme = join(dir, "theme"), live = join(dir, "live"), bin = join(dir, "bin");
  const log = join(dir, "pushes.log"), walks = join(dir, "walks.log"), admin = join(dir, "admin.json");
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
  writeFileSync(log, ""); writeFileSync(walks, "");
  const env = { ...process.env, FAKE_THEME: theme, FAKE_LIVE: live, FAKE_LOG: log, WALK_LOG: walks, FAKE_ADMIN: admin, PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  for (const k of ["Path", "SKIP_QA", "NODE_TEST_CONTEXT", "STOREFRONT_PASSWORD", "RUNS"]) delete env[k];
  writeFileSync(admin, JSON.stringify({ products: [], collections: [], pages: [] }));

  put(live, THEME);
  put(theme, THEME);
  put(repo, {
    ...THEME,
    "design/seo-pages.json": JSON.stringify({ brand: "Acme", pages: ["/", "/products/tee", "/pages/contact"] }),
    "design/state-pages.json": JSON.stringify({ pages: [] }),
    ".shopifyignore": "templates/*.json\nconfig/settings_data.json\nsections/*.json\nlocales/*.json\n",
  });
  const baseline = (extra = {}) => writeFileSync(join(repo, ".editor-baseline.json"), JSON.stringify({ 2: Object.fromEntries([...EDITOR.map((f) => [f, editorHash(THEME[f])]), ...Object.entries(extra).map(([f, s]) => [f, editorHash(s)])]) }));
  baseline();
  const deploy = () => {
    const stamp = spawnSync(process.execPath, ["--input-type=module", "-e", `import { codeHash } from ${JSON.stringify(pathToFileURL(join(repo, "scripts", "review-stamp.mjs")).href)}; console.log(codeHash())`], { cwd: repo, encoding: "utf8" });
    writeFileSync(join(repo, ".review-stamp.json"), JSON.stringify({ hash: stamp.stdout.trim(), at: "test", code: "c.md", security: "s.md" }));
    return spawnSync(process.execPath, [join(repo, "scripts", "deploy.mjs"), "--store", "acme.myshopify.com", "--theme", "2", "--domain", "acme.invalid", "--first-sync", "--scoped"], { cwd: repo, env, encoding: "utf8" });
  };
  const pushed = () => readFileSync(log, "utf8").split("\n").filter(Boolean).flatMap((l) => JSON.parse(l));
  const walked = () => readFileSync(walks, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const pass = () => (existsSync(join(repo, ".qa-pass.json")) ? JSON.parse(readFileSync(join(repo, ".qa-pass.json"), "utf8")) : null);
  return { dir, repo, theme, live, admin, baseline, deploy, pushed, walked, pass };
}

test("a scoped deploy walks only the changed template's pages and writes a scoped QA pass with what did not run", () => {
  const { dir, repo, deploy, pushed, walked, pass } = setup();
  try {
    put(repo, { "sections/specs.liquid": "<div>specs, now longer</div>" });
    const r = deploy();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Scoped lane: sections\/specs\.liquid\./);
    assert.ok(pushed().includes("sections/specs.liquid"));
    const ran = walked();
    assert.ok(!ran.some((w) => w.walk === "carryover-walk"), "no carry-over in the scoped lane");
    assert.deepEqual(ran.find((w) => w.walk === "a11y-walk")?.pages, { A11Y_PAGES: "/products/tee" });
    assert.ok(ran.some((w) => w.walk === "journeys-walk"), "a product page runs the journeys");
    const p = pass();
    assert.equal(p.lane, "scoped");
    assert.deepEqual(p.pages, ["/products/tee"]);
    assert.deepEqual(p.templates, ["product"]);
    assert.ok(p.notRun.some((n) => /^carry-over/.test(n)), JSON.stringify(p.notRun));
    assert.ok(p.notRun.some((n) => /forms \(no form changed\)/.test(n)), JSON.stringify(p.notRun));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a scoped deploy stops before pushing when a changed template is not on the preview, and writes no pass", () => {
  const { dir, repo, theme, baseline, deploy, pushed, walked, pass } = setup();
  try {
    const promo = '{"sections":{"s":{"type":"specs"}},"order":["s"]}';
    put(repo, { "templates/page.promo.json": promo });
    const r = deploy();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /templates\/page\.promo\.json is not on the preview/);
    assert.match(r.stdout, /npm run deploy -- --with-json --json templates\/page\.promo\.json/);
    assert.deepEqual(pushed(), []);
    assert.deepEqual(walked(), []);
    assert.equal(pass(), null);
    // on the preview, but not the repo's copy: the walks would test another version than release ships
    const old = '{"sections":{},"order":[]}';
    put(theme, { "templates/page.promo.json": old });
    baseline({ "templates/page.promo.json": old });
    const again = deploy();
    assert.equal(again.status, 1, again.stdout + again.stderr);
    assert.match(again.stdout, /templates\/page\.promo\.json on the preview is not the repo's copy/);
    assert.deepEqual(pushed(), []);
    assert.equal(pass(), null);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a scoped deploy takes the full run when live has a template the repo lacks", () => {
  const { dir, repo, live, deploy, walked, pass } = setup();
  try {
    put(live, { "templates/product.gift.json": '{"sections":{"s":{"type":"specs"}},"order":["s"]}' });
    put(repo, { "sections/specs.liquid": "<div>specs, now longer</div>" });
    const r = deploy();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /full run instead, because templates\/product\.gift\.json is on live or the preview but not in the repo/);
    assert.ok(walked().some((w) => w.walk === "carryover-walk"), "the full run");
    assert.equal(pass().lane, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a scoped deploy takes the full run when the preview's metaobject template differs from live", () => {
  const { dir, repo, theme, live, baseline, deploy, walked, pass } = setup();
  try {
    const book = "templates/metaobject/book.json", livesBook = '{"sections":{},"order":[]}', previews = '{"sections":{"s":{"type":"specs"}},"order":["s"]}';
    put(live, { [book]: livesBook });
    put(repo, { [book]: livesBook, "sections/specs.liquid": "<div>specs, now longer</div>" });
    put(theme, { [book]: previews });
    baseline({ [book]: previews });
    const r = deploy();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /full run instead, because templates\/metaobject\/book\.json differs from live/);
    assert.ok(walked().some((w) => w.walk === "carryover-walk"), "the full run");
    assert.equal(pass().lane, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a page in design/template-pages.json is walked once the Admin API catalogue proves its template", () => {
  const { dir, repo, admin, deploy, walked, pass } = setup();
  try {
    put(repo, { "sections/rich-text.liquid": "<div>{{ section.settings.text | escape }}</div>", "design/template-pages.json": JSON.stringify({ "page.about": "/pages/about" }) });
    writeFileSync(admin, JSON.stringify({ products: [], collections: [], pages: [{ handle: "about", templateSuffix: "about" }] }));
    const proven = deploy();
    assert.equal(proven.status, 0, proven.stdout + proven.stderr);
    assert.deepEqual(pass().pages, ["/pages/about"]);
    assert.deepEqual(walked().find((w) => w.walk === "a11y-walk")?.pages, { A11Y_PAGES: "/pages/about" });
    rmSync(join(repo, "parity", "catalogue.json"), { force: true });
    writeFileSync(admin, JSON.stringify({ products: [], collections: [], pages: [{ handle: "about", templateSuffix: "" }] }));
    const wrong = deploy();
    assert.equal(wrong.status, 0, wrong.stdout + wrong.stderr);
    assert.match(wrong.stdout, /full run instead, because \/pages\/about uses templates\/page, not templates\/page\.about/);
    assert.equal(pass().lane, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
