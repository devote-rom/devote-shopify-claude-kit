// A store open to logged-in customers only (a B2B dealer store) sends every guest to its login page.
// The page walks run logged out, so on such a store every page was NOT CHECKED, every walk exited 1,
// and deploy called the handover failed on every deploy (Dec 2026). Now a walk that could not check a
// page only because the store sent it to its login page says so once and exits LOGIN_ONLY_EXIT, which
// deploy reports as NOT CHECKED, never as passed (tests/deploy-ledger.test.mjs). On the same kind of
// store `a11y --write-baseline` wrote `{}` and said "Commit it"; it now refuses while any page is NOT CHECKED.
// The walks run here against fake puppeteer-core, chrome-launcher and axe-core modules.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoginGate, LOGIN_ONLY_EXIT, loginOnly } from "../scripts/qa/login-only.mjs";
import { landedElsewhere } from "../scripts/qa/preview-session.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOGIN = "the store's login page came back, not the page (the store is open to logged-in customers only)";

test("loginOnly: every page sent to the login page is a login-only store", () => {
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/products/x", reason: LOGIN }]), true);
  assert.equal(loginOnly([{ path: "/products/x", reason: `Chrome: ${LOGIN}` }]), true);
});

test("loginOnly: a 404 counts with the login page only when the homepage went to login too", () => {
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/pages/stores", reason: "returned 404" }]), true);
  assert.equal(loginOnly([{ path: "/?x=1", reason: LOGIN }, { path: "/pages/stores", reason: "404" }]), true);
  assert.equal(loginOnly([{ path: "/products/x", reason: LOGIN }, { path: "/pages/stores", reason: "returned 404" }]), false, "a broken page is not hidden by one gated page");
  assert.equal(loginOnly([{ path: "/", reason: "returned 404" }]), false, "no login page, no login-only store");
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/pages/x", reason: "https://shop.example/pages/404-info gave 500" }]), false, "a 404 inside a URL is not a 404");
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/pages/x", reason: "https://shop.example/pages/x gave 404" }]), true);
});

test("loginOnly: a public store with one customer-only page is not login-only", () => {
  assert.equal(loginOnly([{ path: "/pages/wholesale", reason: LOGIN }], { checked: 3 }), false);
  assert.equal(loginOnly([{ path: "/pages/wholesale", reason: LOGIN }], { checked: 0 }), true, "nothing else to check: the fast lane's one page");
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }], { checked: 2 }), true, "the guest pages (login, 404) still open on a login-only store");
});

test("the login message the walks print is the one loginOnly looks for", () => {
  assert.ok(isLoginGate({ reason: landedElsewhere("https://shop.example/products/x", "https://shop.example/account/login") }));
});

test("loginOnly: anything else not checked, or any failure, is not a login-only store", () => {
  assert.equal(loginOnly([]), false);
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/x", reason: "Navigation timeout of 90000 ms exceeded" }]), false);
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }, { path: "/x", reason: "Shopify is limiting requests from this computer" }]), false);
  assert.equal(loginOnly([{ path: "/", reason: LOGIN }], { failed: 1 }), false);
  assert.equal(loginOnly([{ path: "/", reason: LOGIN, login: false }]), false, "a walk can say a login page is not the store's gate");
});

// ------------------------------------------------------------------------------ the walks, for real

const FAKE_PUPPETEER = `
const gate = JSON.parse(process.env.FAKE_GATE || "{}");
const pathOf = (u) => new URL(u).pathname;
const gated = (u) => {
  const x = new URL(u);
  if (gate.previewOnly && !x.searchParams.has("preview_theme_id")) return false;
  if (x.pathname.startsWith("/account")) return false;
  return gate.login === "all" || (gate.login || []).includes(x.pathname);
};
const answer = (u) => (gate.notFound || []).includes(pathOf(u)) ? 404 : 200;
// A reading of an empty page: an empty list, and an empty list for any field a walk asks it for.
const data = () => new Proxy([], { get: (t, k) => (k in t || typeof k !== "string" || k === "then" || k === "error" ? t[k] : []) });
function newPage() {
  let at = "about:blank", asked = "";
  const page = {
    goto: async (u) => { asked = pathOf(u); at = gated(u) ? new URL("/account/login", u).toString() : u; const s = answer(u); return { status: () => s, headers: () => ({}) }; },
    url: () => at,
    title: async () => "Store",
    evaluate: async () => { if ((gate.throwOn || []).includes(asked)) throw new TypeError("Cannot read properties of null (reading 'appendChild')"); return gate.page ? JSON.parse(JSON.stringify(gate.page)) : data(); },
    $: async () => null,
    cookies: async () => [],
    screenshot: async () => Buffer.from(""),
    mouse: { move: async () => {} },
    on: () => page,
  };
  return new Proxy(page, { get: (t, k) => (k in t || k === "then" ? t[k] : async () => {}) });
}
const browser = () => ({ newPage: async () => newPage(), createBrowserContext: async () => ({ newPage: async () => newPage(), close: async () => {} }), close: async () => {}, userAgent: async () => "Fake", connected: true, pages: async () => [] });
export default { launch: async () => browser(), connect: async () => browser() };
`;
const FAKE_LAUNCHER = `export const Launcher = { getInstallations: () => ["fake-chrome"] };\nexport async function launch() { return { port: 1, kill: async () => {} }; }\n`;
// Lighthouse through npx: writes a report whose final URL is the login page when FAKE_GATE says so.
const FAKE_NPX = `
const { writeFileSync } = require("node:fs");
const gate = JSON.parse(process.env.FAKE_GATE || "{}");
const a = process.argv.slice(2);
const url = a[a.indexOf("lighthouse@12") + 1];
const out = a.find((x) => x.startsWith("--output-path=")).slice(14);
const u = new URL(url);
const gated = !(gate.previewOnly && !u.searchParams.has("preview_theme_id")) && (gate.login === "all" || (gate.login || []).includes(u.pathname));
const audit = (v) => ({ numericValue: v });
writeFileSync(out, JSON.stringify({
  finalDisplayedUrl: gated ? new URL("/account/login", url).toString() : url,
  categories: { performance: { score: 0.95 } },
  audits: { "network-requests": { details: { items: [] } }, "largest-contentful-paint": audit(1000), "total-blocking-time": audit(0), "cumulative-layout-shift": audit(0) },
}));
`;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "login-only-"));
  const repo = join(dir, "repo"), bin = join(dir, "bin"), tmp = join(dir, "tmp");
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const put = (f, body) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); };
  put("node_modules/puppeteer-core/package.json", '{ "name": "puppeteer-core", "type": "module", "main": "index.js" }');
  put("node_modules/puppeteer-core/index.js", FAKE_PUPPETEER);
  put("node_modules/chrome-launcher/package.json", '{ "name": "chrome-launcher", "type": "module", "main": "index.js" }');
  put("node_modules/chrome-launcher/index.js", FAKE_LAUNCHER);
  put("node_modules/pngjs/package.json", '{ "name": "pngjs", "type": "module", "main": "index.js" }');
  put("node_modules/pngjs/index.js", "export const PNG = { sync: { read: () => ({ width: 1, height: 1, data: Buffer.alloc(4) }), write: () => Buffer.alloc(0) } };\n");
  put("node_modules/pixelmatch/package.json", '{ "name": "pixelmatch", "type": "module", "main": "index.js" }');
  put("node_modules/pixelmatch/index.js", "export default () => 0;\n");
  put("node_modules/axe-core/package.json", '{ "name": "axe-core" }');
  put("node_modules/axe-core/axe.min.js", "window.axe = { run: async () => ({ violations: [] }) };");
  put("design/seo-pages.json", JSON.stringify({ brand: "Acme", pages: ["/", "/collections/all", "/products/tee", "/pages/stores"] }));
  mkdirSync(bin, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(bin, "npx.js"), FAKE_NPX);
  writeFileSync(join(bin, "npx"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "npx.js")}" "$@"\n`);
  chmodSync(join(bin, "npx"), 0o755);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, WALK_PACE_MS: "0", BROWSERS_PAUSE_MS: "0", BROWSERS_RETRY_MS: "0", TEMP: tmp, TMP: tmp, TMPDIR: tmp, PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  for (const k of ["Path", "NODE_TEST_CONTEXT", "PREVIEW_COOKIE", "PRELAUNCH", "RUNS", "SEO_PAGES", "A11Y_PAGES", "WIDTH_PAGES", "VISUAL_PAGES", "LIVE_PAGES", "BROWSERS_PAGES", "BROWSERS_ENGINES", "SPEED_PAGES"]) delete env[k];
  const run = (script, gate, args = [], extra = {}) => new Promise((ok) => {
    const child = spawn(process.execPath, [join(repo, "scripts", "qa", script), ...args], {
      cwd: repo,
      env: { ...env, PREVIEW_URL: "https://shop.example/?preview_theme_id=2", LIVE_URL: "https://shop.example/", FAKE_GATE: JSON.stringify(gate), ...extra },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });
  return { repo, run };
}

const ONCE = /store is login-only/g;
const saysOnce = (out) => assert.equal((out.match(ONCE) || []).length, 1, out);

for (const [walk, extra] of [
  ["a11y-walk.mjs", {}],
  ["seo-walk.mjs", {}],
  ["widths-walk.mjs", {}],
  ["visual-walk.mjs", {}],
  ["browsers-walk.mjs", { BROWSERS_ENGINES: "android-pixel" }],
  ["live-compare-walk.mjs", {}],
]) {
  test(`${walk}: every page sent to the login page says so once and exits ${LOGIN_ONLY_EXIT}, not 1`, async (t) => {
    const r = await setup(t).run(walk, { login: "all" }, [], extra);
    saysOnce(r.out);
    assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
  });
}

test("browsers: a script error while a page goes to the login page still counts as the login gate", async (t) => {
  const r = await setup(t).run("browsers-walk.mjs", { login: "all", throwOn: ["/products/tee"] }, [], { BROWSERS_ENGINES: "android-pixel" });
  saysOnce(r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("browsers: the same script error on a page that stayed put is still NOT CHECKED and exits 1", async (t) => {
  const r = await setup(t).run("browsers-walk.mjs", { throwOn: ["/products/tee"] }, [], { BROWSERS_ENGINES: "android-pixel" });
  assert.match(r.out, /NOT CHECKED \/products\/tee .*appendChild/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("journeys: live and preview both sending guests to login says so once, exits 3 and looks for nothing", async (t) => {
  const r = await setup(t).run("journeys-walk.mjs", { login: "all" });
  saysOnce(r.out);
  assert.doesNotMatch(r.out, /NOT FOUND/, r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("a11y: a login-gated store's 404 for a hidden page still counts as login-only", async (t) => {
  const r = await setup(t).run("a11y-walk.mjs", { login: "all", notFound: ["/pages/stores"] });
  saysOnce(r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("a11y: a store with no login gate passes as before, and a page that is only broken still exits 1", async (t) => {
  const { run } = setup(t);
  const open = await run("a11y-walk.mjs", {});
  assert.doesNotMatch(open.out, ONCE, open.out);
  assert.equal(open.status, 0, open.out);
  const broken = await run("a11y-walk.mjs", { notFound: ["/pages/stores"] });
  assert.doesNotMatch(broken.out, ONCE, broken.out);
  assert.equal(broken.status, 1, broken.out);
});

test("a11y: a public store with one customer-only page exits 1, not login-only", async (t) => {
  const r = await setup(t).run("a11y-walk.mjs", { login: ["/pages/stores"] });
  assert.match(r.out, /\/pages\/stores .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("live comparison: the preview alone sent to the login page is a defect, never login-only", async (t) => {
  const r = await setup(t).run("live-compare-walk.mjs", { login: "all", previewOnly: true });
  assert.match(r.out, /NOT CHECKED \/ at \d+px: the preview: the store's login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("speed: live sent to the login page says so once and exits 3; the preview alone exits 1", { skip: process.platform === "win32" && "npx is Node's own on Windows, so Lighthouse cannot be faked there (runs on the Mac CI)" }, async (t) => {
  const { run } = setup(t);
  const gated = await run("speed-walk.mjs", { login: "all" }, [], { RUNS: "1" });
  saysOnce(gated.out);
  assert.equal(gated.status, LOGIN_ONLY_EXIT, gated.out);
  const preview = await run("speed-walk.mjs", { login: "all", previewOnly: true }, [], { RUNS: "1" });
  assert.match(preview.out, /preview_theme_id=2.*login page came back/, preview.out);
  assert.doesNotMatch(preview.out, ONCE, preview.out);
  assert.equal(preview.status, 1, preview.out);
});

test("a11y --write-baseline refuses, and writes nothing, while any page is NOT CHECKED", async (t) => {
  const { repo, run } = setup(t);
  const file = join(repo, "scripts", "qa", "a11y-baseline.json");
  for (const gate of [{ login: "all" }, { notFound: ["/pages/stores"] }]) {
    const r = await run("a11y-walk.mjs", gate, ["--write-baseline"]);
    assert.equal(r.status, 1, r.out);
    assert.equal(existsSync(file), false, `wrote a baseline: ${r.out}`);
    assert.match(r.out, /Not writing .*a11y-baseline\.json/, r.out);
    assert.doesNotMatch(r.out, /Commit it/, r.out);
  }
  const ok = await run("a11y-walk.mjs", {}, ["--write-baseline"]);
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { home: {}, collection: {}, product: {}, page: {} });
});

// An older theme (Dec 2026) failed the SEO walk on 32 problems live had too, so no full deploy
// could ever pass. --write-baseline reads live once; the same refusals as the a11y baseline apply.
const SEO_PAGE = { lang: "en", title: "A page title of a sensible length here", descriptions: ["A description long enough to be used by a search engine as the snippet text."], canonicals: [], robots: [], og: { title: "t", description: "d", image: "i", type: "website", url: "u" }, hreflang: [], h1s: [], headings: [], images: [{ src: "a.jpg", alt: null, decorative: false, visible: true }], ld: [], links: [] };
async function siteServer(t) {
  const server = createServer((req, res) => {
    if (req.url.startsWith("/robots.txt")) { res.end("User-agent: *\nSitemap: http://x/sitemap.xml\n"); return; }
    if (req.url.startsWith("/sitemap.xml")) { res.end("<urlset></urlset>"); return; }
    res.statusCode = 404; res.end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/`;
}

test("seo --write-baseline reads live only, refuses while anything is NOT CHECKED, and then only new FAILs fail", async (t) => {
  const { repo, run } = setup(t);
  const live = await siteServer(t);
  const file = join(repo, "scripts", "qa", "seo-walk-baseline.json");
  const fromPreview = await run("seo-walk.mjs", { page: SEO_PAGE }, ["--write-baseline"], { PREVIEW_URL: `${live}?preview_theme_id=2` });
  assert.equal(fromPreview.status, 1, fromPreview.out);
  assert.match(fromPreview.out, /Not writing .*seo-walk-baseline\.json: give it the live site/, fromPreview.out);
  for (const gate of [{ login: "all", page: SEO_PAGE }, { notFound: ["/pages/stores"], page: SEO_PAGE }]) {
    const r = await run("seo-walk.mjs", gate, ["--write-baseline"], { PREVIEW_URL: live });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /Not writing .*seo-walk-baseline\.json/, r.out);
    assert.equal(existsSync(file), false, `wrote a baseline: ${r.out}`);
  }

  const before = await run("seo-walk.mjs", { page: SEO_PAGE }, [], { PREVIEW_URL: `${live}?preview_theme_id=2` });
  assert.equal(before.status, 1, "with no baseline, live's own problems fail: " + before.out);

  const wrote = await run("seo-walk.mjs", { page: SEO_PAGE }, ["--write-baseline"], { PREVIEW_URL: live });
  assert.equal(wrote.status, 0, wrote.out);
  assert.match(wrote.out, /Commit it/, wrote.out);
  assert.equal(JSON.parse(readFileSync(file, "utf8"))["/"]["h1: no H1"], 1);

  const same = await run("seo-walk.mjs", { page: SEO_PAGE }, [], { PREVIEW_URL: `${live}?preview_theme_id=2` });
  assert.equal(same.status, 0, same.out);
  assert.match(same.out, /KNOWN \(\d+, live had them too/, same.out);
  assert.match(same.out, /\/  h1: no H1/, same.out);

  const worse = await run("seo-walk.mjs", { page: { ...SEO_PAGE, lang: "", images: [...SEO_PAGE.images, { src: "b.jpg", alt: null }] } }, [], { PREVIEW_URL: `${live}?preview_theme_id=2` });
  assert.equal(worse.status, 1, worse.out);
  assert.match(worse.out, /FAIL \(\d+\)\n(.*\n)*  \/  lang: <html> has no lang/, worse.out);
  assert.match(worse.out, /2 image\(s\) with no alt attribute: a\.jpg, b\.jpg \(2, baseline 1\)/, worse.out);
});

test("visual --approve with pages NOT CHECKED does not say every picture was approved", async (t) => {
  const r = await setup(t).run("visual-walk.mjs", { login: "all" }, ["--approve"]);
  assert.equal(r.status, 1, r.out);
  assert.doesNotMatch(r.out, /Approved\. These are now what the next run compares against/, r.out);
  assert.match(r.out, /NOT CHECKED .*kept/, r.out);
});
