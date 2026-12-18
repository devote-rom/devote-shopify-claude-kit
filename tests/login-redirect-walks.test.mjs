// The forms and carry-over walks read pages with fetch, which follows redirects. A store open to
// logged-in customers only answers a guest with a 302 to /account/login, so a walk that reads after
// the redirect compares the login page under the other page's name and passes. A page that lands on
// the login or password page is NOT CHECKED; /account/login asked for itself, and a market redirect
// such as /en-au/, still read. Runs the real walks against a local pretend store and a fake Shopify CLI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOGIN_ONLY_EXIT } from "../scripts/qa/login-only.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FAKE_CLI = `
const { mkdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const a = process.argv.slice(2);
if (a[0] === "theme" && a[1] === "list") { console.log(JSON.stringify([{ id: 1, role: "live" }])); process.exit(0); }
if (a[0] === "theme" && a[1] === "pull") {
  const dest = a[a.indexOf("--path") + 1];
  mkdirSync(join(dest, "layout"), { recursive: true });
  writeFileSync(join(dest, "layout", "theme.liquid"), process.env.FAKE_LAYOUT || "<html><body>{{ content_for_layout }}</body></html>");
  process.exit(0);
}
process.exit(1);
`;

const html = (title, body) => `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;
const LOGIN = html("Account", '<h1>Log in</h1><form action="/account/login" method="post"><input type="hidden" name="form_type" value="customer_login"><input name="customer[email]"></form>');
// Code an app embed loads on every page the theme draws, the login page included.
const EMBED = '<script src="https://cdn.widget.example/w.js"></script>';

// loginOnly: every page sends guests to the login page, live and preview (a B2B dealer store);
// previewLogin: only the preview does. The catalogue still answers, as the Admin API would.
// shut: the whole store, live and preview, sits behind the storefront password (a store with no
// custom domain yet); the cookie "unlocked=1" opens it.
function startStore({ gated, previewPassword, loginOnly, previewLogin, onlyGatedProducts, shut }) {
  const server = createServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    const u = new URL(req.url, origin), p = u.pathname;
    const send = (status, type, text, headers = {}) => { res.writeHead(status, { "content-type": type, ...headers }); res.end(text); };
    const page = (title, body) => send(200, "text/html; charset=utf-8", html(title, body));
    const go = (to) => send(302, "text/plain", "", { location: to });
    const pages = ["/pages/open", "/pages/market", ...(gated ? ["/pages/gated"] : [])];
    const products = [...(onlyGatedProducts ? [] : [{ handle: "open", product_type: "Tent" }]), ...(gated ? [{ handle: "gated", product_type: "Swag" }] : [])]
      .map((x, i) => ({ id: i + 1, title: x.handle, vendor: "Fixture", tags: [], variants: [{ id: i + 10, price: "10.00", available: true }], ...x }));
    if (shut && p !== "/password" && !/unlocked=1/.test(req.headers.cookie || "")) return go("/password");
    if (p === "/account/login" && (loginOnly || previewLogin)) return send(200, "text/html; charset=utf-8", LOGIN.replace("</body>", `${EMBED}</body>`));
    if ((loginOnly || (previewLogin && u.searchParams.has("preview_theme_id"))) && !["/account/login", "/products.json", "/collections.json"].includes(p)) return go("/account/login");
    if (p === "/") return page("Home", '<a href="/products/open">Open</a><a href="/collections/all">All</a>');
    if (p === "/sitemap.xml") return send(200, "application/xml", `<sitemapindex><sitemap><loc>${origin}/sitemap_pages_1.xml</loc></sitemap></sitemapindex>`);
    if (p === "/sitemap_pages_1.xml") return send(200, "application/xml", `<urlset>${pages.map((x) => `<url><loc>${origin}${x}</loc></url>`).join("")}</urlset>`);
    if (p === "/products.json") return send(200, "application/json", JSON.stringify({ products }));
    if (p === "/collections.json") return send(200, "application/json", JSON.stringify({ collections: [] }));
    if (previewPassword && u.searchParams.has("preview_theme_id") && p === "/pages/open") return go("/password");
    if (previewPassword && u.searchParams.has("preview_theme_id") && p === "/products/open") return go("/en-au/password");
    if (p === "/password" || p === "/en-au/password") return page("Opening soon", "<h1>Opening soon</h1>");
    if (p === "/account/login") return send(200, "text/html; charset=utf-8", LOGIN);
    if (p === "/account/register" || p === "/pages/account") return go("/account/login");
    if (p === "/pages/gated" || p === "/products/gated") return go("/account/login");
    if (p === "/pages/market") return go("/en-au/pages/market");
    if (p === "/en-au/pages/market") return page("Market", "<h1>Market page</h1>");
    if (p === "/pages/open") return page("Open", '<h1>Open page</h1><div class="klaviyo-form-AbC123"></div>');
    if (p === "/products/open") return page("Open", "<h1>Open tent</h1><p>Sleeps two.</p>");
    if (p === "/collections/all") return page("All", "<h1>All</h1>");
    return send(404, "text/html", html("Not found", "<h1>Not found</h1>"));
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, base: `http://127.0.0.1:${server.address().port}` })));
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "login-redirect-"));
  const repo = join(dir, "repo"), bin = join(dir, "bin"), tmp = join(dir, "tmp");
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const runJs = join(bin, "node_modules", "@shopify", "cli", "bin", "run.js");
  mkdirSync(dirname(runJs), { recursive: true });
  mkdirSync(tmp, { recursive: true });
  writeFileSync(runJs, FAKE_CLI);
  writeFileSync(join(bin, "shopify"), `#!/bin/sh\nexec "${process.execPath}" "${runJs}" "$@"\n`);
  chmodSync(join(bin, "shopify"), 0o755);
  writeFileSync(join(bin, "shopify.cmd"), `@"${process.execPath}" "%~dp0node_modules\\@shopify\\cli\\bin\\run.js" %*\r\n`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, WALK_PACE_MS: "0", TEMP: tmp, TMP: tmp, TMPDIR: tmp, PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  delete env.Path;
  delete env.PREVIEW_COOKIE;
  delete env.FORMS_PAGES;
  const run = (script, args, extra = {}) => new Promise((ok) => {
    const child = spawn(process.execPath, [join(repo, "scripts", "qa", script), ...args], { cwd: repo, env: { ...env, ...extra } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (status) => ok({ status, out }));
  });
  return { run };
}

async function store(t, opts) {
  const s = await startStore(opts);
  t.after(() => new Promise((ok) => s.server.close(ok)));
  return s.base;
}

const forms = (run, base, extra) => run("forms-walk.mjs", [], { LIVE_URL: `${base}/`, PREVIEW_URL: `${base}/?preview_theme_id=2`, ...extra });
const carryover = (run, base, extra) => run("carryover-walk.mjs", ["--store", "acme.myshopify.com", "--theme", "2", "--domain", "fixture.example", "--fresh"], { CARRYOVER_BASE: base, ...extra });
const ONCE = /store is login-only/g;
const saysOnce = (out) => assert.equal((out.match(ONCE) || []).length, 1, out);

test("forms: a page the store sends to its login page is NOT CHECKED and the walk exits 1", async (t) => {
  const base = await store(t, { gated: true });
  const r = await forms(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/pages\/gated: .*login page came back/, r.out);
  assert.doesNotMatch(r.out, /NOT CHECKED +\/pages\/(open|market)\b/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: an account page or a page named account sent to the login page is NOT CHECKED", async (t) => {
  const base = await store(t, { gated: false });
  const r = await forms(setup(t).run, base, { FORMS_PAGES: "/account/register,/pages/account" });
  assert.match(r.out, /NOT CHECKED +\/account\/register: .*login page came back/, r.out);
  assert.match(r.out, /NOT CHECKED +\/pages\/account: .*login page came back/, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: the preview landing on the password page, with or without a market prefix, is NOT CHECKED", async (t) => {
  const base = await store(t, { gated: false, previewPassword: true });
  const r = await forms(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/pages\/open: the preview: .*password page came back/, r.out);
  assert.match(r.out, /NOT CHECKED +\/products\/open: the preview: .*password page came back/, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: normal pages and a market redirect still pass", async (t) => {
  const base = await store(t, { gated: false });
  const r = await forms(setup(t).run, base);
  assert.doesNotMatch(r.out, /NOT CHECKED/, r.out);
  assert.equal(r.status, 0, r.out);
});

test("forms: /account/login asked for itself is read", async (t) => {
  const base = await store(t, { gated: false });
  const r = await forms(setup(t).run, base, { FORMS_PAGES: "/account/login" });
  assert.doesNotMatch(r.out, /NOT CHECKED/, r.out);
  assert.match(r.out, /2 with forms on the live site/, r.out);
  assert.equal(r.status, 0, r.out);
});

test("carry-over: a product the store sends to its login page is NOT CHECKED and the walk exits 1", async (t) => {
  const base = await store(t, { gated: true });
  const r = await carryover(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/products\/gated\b/, r.out);
  assert.doesNotMatch(r.out, /NOT CHECKED +\/products\/open\b/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("carry-over: a normal product page still passes", async (t) => {
  const base = await store(t, { gated: false });
  const r = await carryover(setup(t).run, base);
  assert.doesNotMatch(r.out, /NOT CHECKED/, r.out);
  assert.match(r.out, /Carry-over: .* 0 not checked\./, r.out);
  assert.equal(r.status, 0, r.out);
});

// A store open to logged-in customers only (scripts/qa/login-only.mjs): the walk says so once and exits
// LOGIN_ONLY_EXIT, which deploy lists as NOT CHECKED. Only live sent to its login page counts: the
// preview alone going there is a defect in the preview.

test(`forms: a login-only store says so once and exits ${LOGIN_ONLY_EXIT}, not 1`, async (t) => {
  const base = await store(t, { loginOnly: true });
  const r = await forms(setup(t).run, base);
  saysOnce(r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("forms: only the preview sending guests to the login page is NOT CHECKED and exits 1, never login-only", async (t) => {
  const base = await store(t, { previewLogin: true });
  const r = await forms(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/: the preview: .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: one customer-only page named on a public store stays NOT CHECKED and exits 1", async (t) => {
  const base = await store(t, { gated: true });
  const r = await forms(setup(t).run, base, { FORMS_PAGES: "/pages/gated" });
  assert.match(r.out, /NOT CHECKED +\/pages\/gated: the live site: .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test(`carry-over: a login-only store says so once and exits ${LOGIN_ONLY_EXIT}, not 1`, async (t) => {
  const base = await store(t, { loginOnly: true });
  const r = await carryover(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/products\/open: the before theme: .*login page came back/, r.out);
  saysOnce(r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("carry-over: on a login-only store, code an app embed loads is read from the preview's login page, not called missing", async (t) => {
  const base = await store(t, { loginOnly: true });
  const r = await carryover(setup(t).run, base, { FAKE_LAYOUT: `<html><body>{{ content_for_layout }}${EMBED}</body></html>` });
  assert.doesNotMatch(r.out, /FAIL .*cdn\.widget\.example/, r.out);
  assert.match(r.out, /Carry-over: 1 things the before theme does, 1 kept/, r.out);
  assert.equal(r.status, LOGIN_ONLY_EXIT, r.out);
});

test("carry-over: a login-only store still fails on what the new build is missing", async (t) => {
  const base = await store(t, { loginOnly: true });
  const r = await carryover(setup(t).run, base, { FAKE_LAYOUT: '<html><body>{{ content_for_layout }}<script src="https://cdn.other.example/x.js"></script></body></html>' });
  assert.match(r.out, /FAIL .*cdn\.other\.example/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("carry-over: only the preview sending guests to the login page is NOT CHECKED and exits 1, never login-only", async (t) => {
  const base = await store(t, { previewLogin: true });
  const r = await carryover(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/products\/open: the preview: .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: before launch the live address is the old site, so its login page never makes the store login-only", async (t) => {
  const base = await store(t, { loginOnly: true });
  const r = await forms(setup(t).run, base, { PRELAUNCH: "1" });
  assert.match(r.out, /NOT CHECKED: could not fetch .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("carry-over: every sampled product sent to login on a store whose homepage is public stays NOT CHECKED and exits 1", async (t) => {
  const base = await store(t, { gated: true, onlyGatedProducts: true });
  const r = await carryover(setup(t).run, base);
  assert.match(r.out, /NOT CHECKED +\/products\/gated: the before theme: .*login page came back/, r.out);
  assert.doesNotMatch(r.out, ONCE, r.out);
  assert.equal(r.status, 1, r.out);
});

test("forms: a store with no custom domain, behind its password, is read on live and preview with the password cookie", async (t) => {
  const base = await store(t, { gated: false, shut: true });
  const r = await forms(setup(t).run, base, { PREVIEW_COOKIE: "unlocked=1" });
  assert.doesNotMatch(r.out, /NOT CHECKED/, r.out);
  assert.match(r.out, /Forms: \d+ pages compared/, r.out);
  assert.equal(r.status, 0, r.out);
});
