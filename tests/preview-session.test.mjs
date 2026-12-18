// Before launch the walks must test the myshopify.com preview, never the old site on the real domain.
// Run with: npm test
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cookiesFrom, landedElsewhere, liveCookie, mergeCookies, onLoginPage, onPasswordPage, ownAddress, servesShopify, settledRead, unlock, walkTarget } from "../scripts/qa/preview-session.mjs";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// A fake fetch: each call answers with the next response, and the calls are recorded.
function stub(responses) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), opts });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    const { status = 200, headers = {}, setCookie = [], body = "" } = next;
    const h = new Headers(headers);
    h.getSetCookie = () => setCookie;
    return { status, headers: h, text: async () => body, arrayBuffer: async () => new ArrayBuffer(0) };
  };
  return calls;
}

test("servesShopify: each of Shopify's headers counts", async () => {
  for (const headers of [{ "x-shopid": "1" }, { "powered-by": "Shopify" }, { "x-shopify-stage": "production" }]) {
    stub([{ headers }]);
    assert.equal(await servesShopify("www.example.com.au"), true);
  }
});

test("servesShopify: an old site with no Shopify headers is false", async () => {
  stub([{ headers: { server: "Apache", "x-powered-by": "PHP/8.2" } }]);
  assert.equal(await servesShopify("www.example.com.au"), false);
});

test("servesShopify: follows redirects itself, at most 3 hops", async () => {
  const calls = stub([
    { status: 301, headers: { location: "https://example.com.au/" } },
    { status: 302, headers: { location: "/home" } },
    { headers: { "x-shopid": "9" } },
  ]);
  assert.equal(await servesShopify("example.com.au"), true);
  assert.equal(calls[0].opts.redirect, "manual");
  assert.equal(calls[2].url, "https://example.com.au/home");

  stub([1, 2, 3, 4].map(() => ({ status: 301, headers: { location: "https://loop.example/" } })).concat([{ headers: { "x-shopid": "1" } }]));
  assert.equal(await servesShopify("loop.example"), false);
});

test("servesShopify: a network error is unknown (null), never false", async () => {
  stub([new Error("getaddrinfo ENOTFOUND")]);
  assert.equal(await servesShopify("www.example.com.au"), null);
});

test("unlock: takes the password page's cookies and token, posts with them, proves the store opened", async () => {
  const calls = stub([
    { status: 200, setCookie: ["_shopify_essential=s1; path=/; secure"], body: '<form><input type="hidden" name="authenticity_token" value="tok/1" /></form>' },
    { status: 302, headers: { location: "https://some-store.example/" } },
    { status: 200 },
  ]);
  assert.equal(await unlock("https://some-store.example", "pa ss&1"), "_shopify_essential=s1");
  assert.equal(calls[0].url, "https://some-store.example/password");
  assert.equal(calls[1].opts.method, "POST");
  assert.equal(calls[1].opts.redirect, "manual");
  assert.equal(calls[1].opts.headers.cookie, "_shopify_essential=s1");
  assert.equal(calls[1].opts.headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(calls[1].opts.body, "form_type=storefront_password&utf8=%E2%9C%93&password=pa%20ss%261&authenticity_token=tok%2F1");
  assert.equal(calls[2].url, "https://some-store.example/");
  assert.equal(calls[2].opts.headers.cookie, "_shopify_essential=s1");
});

test("unlock: a home page that still sends you to /password means the password was rejected", async () => {
  stub([
    { status: 200, setCookie: ["_shopify_essential=s1"] },
    { status: 302, headers: { location: "https://some-store.example/password" } },
    { status: 302, headers: { location: "https://some-store.example/password" } },
  ]);
  await assert.rejects(unlock("https://some-store.example", "wrong"), /storefront password rejected/);
});

test("cookie helpers", () => {
  assert.equal(cookiesFrom(["a=1; Path=/", "b=2"]), "a=1; b=2");
  assert.equal(mergeCookies("a=1; b=2", "b=3; c=4"), "a=1; b=3; c=4");
  assert.equal(mergeCookies("", undefined), "");
});

const base = { domain: "www.example.com.au", store: "some-store.myshopify.example", theme: "123" };

test("walkTarget: a domain on Shopify keeps the preview on the real domain", () => {
  assert.deepEqual(walkTarget({ ...base, servesShopify: true }), {
    previewUrl: "https://www.example.com.au/?preview_theme_id=123", liveUrl: "https://www.example.com.au/", prelaunch: false, needsPassword: false,
  });
});

test("walkTarget: could not check carries on as before", () => {
  const t = walkTarget({ ...base, servesShopify: null });
  assert.equal(t.prelaunch, false);
  assert.equal(t.previewUrl, "https://www.example.com.au/?preview_theme_id=123");
});

test("walkTarget: not launched, with a password, walks the myshopify preview and keeps the old site to compare", () => {
  assert.deepEqual(walkTarget({ ...base, servesShopify: false, password: "x" }), {
    previewUrl: "https://some-store.myshopify.example/?preview_theme_id=123", liveUrl: "https://www.example.com.au/", prelaunch: true, needsPassword: false,
  });
});

test("walkTarget: not launched, no password, walks nothing", () => {
  const t = walkTarget({ ...base, servesShopify: false, password: "" });
  assert.equal(t.needsPassword, true);
  assert.equal(t.previewUrl, null);
});

test("onPasswordPage: the storefront password page is never a page that was checked", () => {
  assert.equal(onPasswordPage("https://some-store.example/password"), true);
  assert.equal(onPasswordPage("https://some-store.example/password?x=1"), true);
  assert.equal(onPasswordPage("https://some-store.example/pages/password-reset"), false);
  assert.equal(onPasswordPage("https://some-store.example/"), false);
});

test("onPasswordPage: a market's password page is the password page too", () => {
  assert.equal(onPasswordPage("https://some-store.example/en-au/password"), true);
  assert.equal(onPasswordPage("https://some-store.example/fr/password/"), true);
  assert.equal(onPasswordPage("https://some-store.example/zh-hans/password"), true);
  assert.equal(onPasswordPage("https://some-store.example/en-au-x/password"), true);
  assert.equal(onPasswordPage("https://some-store.example/pages/en-au/password"), false);
  assert.match(landedElsewhere("https://example.com/products/x?preview_theme_id=1", "https://example.com/en-au/password"), /password page came back/);
});

test("onLoginPage: an account page or a page named account that lands on login is not the page asked for", () => {
  const L = "https://example.com/account/login";
  assert.equal(onLoginPage(L, "/account/register"), true);
  assert.equal(onLoginPage(L, "/pages/account"), true);
  assert.equal(onLoginPage(L, "/account"), true);
  assert.equal(onLoginPage("https://example.com/zh-hans/account/login", "/pages/x"), true);
  assert.equal(onLoginPage("https://example.com/en-au-x/account/login", "/pages/x"), true);
  assert.equal(landedElsewhere("https://example.com/pages/x", "https://example.com/zh-hans/pages/x"), "", "a market redirect is still the page");
  assert.equal(onLoginPage("https://example.com/account/register", "/account/register"), false);
  assert.equal(onLoginPage("https://example.com/account/login/", "/account/login?x=1"), false);
  assert.equal(onLoginPage("https://example.com/en-au/account/login", "/account/login"), false, "the login page asked for, behind a market redirect");
  assert.equal(onLoginPage("https://shopify.com/1/account", "/account/login"), false, "the login page asked for, on new customer accounts");
});

test("onLoginPage: the login page standing in for another page, never an account page that was asked for", () => {
  const L = "https://example.com/account/login";
  assert.equal(onLoginPage(L, "/collections"), true);
  assert.equal(onLoginPage("https://example.com/en-au/account/login?return_url=%2F", "/"), true);
  assert.equal(onLoginPage("https://example.com/customer_authentication/redirect", "/cart"), true);
  assert.equal(onLoginPage(L, "/account/login"), false);
  assert.equal(onLoginPage("https://example.com/collections", "/collections"), false);
  assert.equal(onLoginPage("https://example.com/pages/account/login-help", "/"), false);
  assert.equal(onLoginPage("not a url", "/"), false);
});

// A fake page: each read takes the next step, { go: url } to navigate first, { fail: message } to throw.
function fakePage(url, steps) {
  let now = url;
  const at = () => now;
  const read = async () => {
    const s = steps.shift() || {};
    if (s.go) now = s.go;
    if (s.fail) throw new Error(s.fail);
    return "read";
  };
  return { at, read, left: () => steps.length };
}
const DESTROYED = "Execution context was destroyed, most likely because of a navigation.";
const settled = (p, asked) => settledRead(p.at, p.read, asked, { waitMs: 1 });

test("settledRead: a guest sent to login is not checked, whether the read broke or not", async () => {
  const login = "https://example.com/account/login";
  assert.match((await settled(fakePage("https://example.com/cart", [{ go: login, fail: DESTROYED }]), "/cart")).error, /login page came back/);
  assert.match((await settled(fakePage("https://example.com/cart", [{ go: login }]), "/cart")).error, /login page came back/);
  assert.match((await settled(fakePage(login, []), "/")).error, /login page came back/, "already there before the read");
  assert.deepEqual(await settled(fakePage(login, []), "/account/login"), { data: "read" });
});

test("settledRead: any read that broke while the page went to the login page is the login gate", async () => {
  const login = "https://example.com/account/login";
  const NULL_HEAD = "Cannot read properties of null (reading 'appendChild')";
  assert.match((await settled(fakePage("https://example.com/products/x", [{ go: login, fail: NULL_HEAD }]), "/products/x")).error, /login page came back/);
  let now = "https://example.com/products/x";
  const later = { at: () => now, read: async () => { setTimeout(() => (now = login), 0); throw new Error(NULL_HEAD); } };
  assert.match((await settledRead(later.at, later.read, "/products/x", { waitMs: 5 })).error, /login page came back/, "the redirect landed just after the read broke");
});

test("settledRead: a page that reloads itself is read again, once", async () => {
  const u = "https://example.com/cart";
  assert.deepEqual(await settled(fakePage(u, [{ fail: DESTROYED }]), "/cart"), { data: "read" });
  const p = fakePage(u, [{ fail: DESTROYED }, { fail: DESTROYED }, {}]);
  assert.match((await settled(p, "/cart")).error, /kept navigating/);
  assert.equal(p.left(), 1, "never a third read");
});

test("settledRead: a page that goes elsewhere, or fails for another reason, is not checked", async () => {
  const u = "https://example.com/cart";
  assert.match((await settled(fakePage(u, [{ go: "https://example.com/pages/other", fail: DESTROYED }]), "/cart")).error, /went to \/pages\/other/);
  const p = fakePage(u, [{ fail: "boom" }, {}]);
  assert.equal((await settled(p, "/cart")).error, "boom");
  assert.equal(p.left(), 1, "not tried again");
  assert.deepEqual(await settled(fakePage("https://example.com/en-au/cart", []), "/cart"), { data: "read" }, "a redirect before the read is not a failure");
});

test("a locked browser profile does not end the run; any other error still does", () => {
  const mod = new URL("../scripts/qa/preview-session.mjs", import.meta.url).href;
  const run = (code, path) => spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { ignoreLockedProfiles } from ${JSON.stringify(mod)}; ignoreLockedProfiles();
     Promise.reject(Object.assign(new Error("x"), { code: ${JSON.stringify(code)}, path: ${JSON.stringify(path)} }));
     setTimeout(() => console.log("carried on"), 50);`], { encoding: "utf8" });
  const ok = run("EBUSY", "D:\\tmp\\puppeteer_dev_chrome_profile-abc\\lockfile");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /carried on/);
  assert.equal(run("EPERM", "/tmp/puppeteer_dev_firefox_profile-abc/x.sqlite").status, 0);
  assert.notEqual(run("EBUSY", "D:\\tmp\\other\\lockfile").status, 0);
  assert.notEqual(run("ENOENT", "/tmp/puppeteer_dev_chrome_profile-abc/lockfile").status, 0);
});

// The speed walk only learns where Lighthouse ended up from its report. On a page that sends guests to
// login with JavaScript after load, Lighthouse 12 reported finalDisplayedUrl /account/login and the
// walk printed the login page's score (100, 2 KB) as the page's and exited 0 (local page, 7 Dec 2026).
test("landedElsewhere: Lighthouse ending on the login or password page is not the page's score", () => {
  assert.match(landedElsewhere("http://127.0.0.1:8931/products/x?pb=0", "http://127.0.0.1:8931/account/login"), /login page came back/);
  assert.match(landedElsewhere("https://example.com/?preview_theme_id=1&pb=0", "https://example.com/en-au/account/login?return_url=%2F"), /login page came back/);
  assert.match(landedElsewhere("https://example.com/", "https://example.com/password"), /password page came back/);
  assert.equal(landedElsewhere("https://example.com/products/x?pb=0", "https://example.com/products/x"), "");
  assert.equal(landedElsewhere("https://example.com/products/x", "https://example.com/en-au/products/x"), "", "a market redirect is still the page");
  assert.equal(landedElsewhere("https://example.com/account/login", "https://example.com/account/login"), "", "the login page asked for is measured");
});

// --domain is the store's own myshopify.com address when it has no custom domain yet.
test("ownAddress: behind the storefront password is shut", async () => {
  const calls = stub([{ status: 302, headers: { location: "https://something.myshopify.example/password", "powered-by": "Shopify" } }]);
  assert.deepEqual(await ownAddress("something.myshopify.example"), { shut: true, movedTo: null });
  assert.equal(calls[0].url, "https://something.myshopify.example/");
  assert.equal(calls[0].opts.redirect, "manual");
});

test("ownAddress: a store that now has a custom domain redirects to it", async () => {
  stub([{ status: 301, headers: { location: "https://www.example.com.au/" } }]);
  assert.deepEqual(await ownAddress("something.myshopify.example"), { shut: false, movedTo: "www.example.com.au" });
});

test("ownAddress: an open store answers itself; an unreachable one is unknown", async () => {
  stub([{ status: 200, headers: { "powered-by": "Shopify" } }]);
  assert.deepEqual(await ownAddress("something.myshopify.example"), { shut: false, movedTo: null });
  stub([{ status: 302, headers: { location: "/en-au/password" } }]);
  assert.deepEqual(await ownAddress("something.myshopify.example"), { shut: true, movedTo: null });
  stub([new Error("ENOTFOUND")]);
  assert.equal(await ownAddress("something.myshopify.example"), null);
});

test("liveCookie: the storefront password cookie goes to live only when live is the same store as the preview", () => {
  assert.equal(liveCookie("https://something.myshopify.example/", "https://something.myshopify.example/?preview_theme_id=1", "a=1"), "a=1");
  assert.equal(liveCookie("https://www.example.com.au/", "https://something.myshopify.example/?preview_theme_id=1", "a=1"), "", "the old site never gets the store's cookie");
  assert.equal(liveCookie("https://something.myshopify.example/", "https://something.myshopify.example/?preview_theme_id=1", ""), "");
  assert.equal(liveCookie("not a url", "https://something.myshopify.example/", "a=1"), "");
});
