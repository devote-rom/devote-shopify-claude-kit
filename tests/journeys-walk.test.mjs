// The journeys walk's rules, without a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cartCountFrom, compareJourney, guestLoginGate, isFormSend, isPopupApp, isTracking, moneyMatches, newProblems, parseStep, pickProducts,
  pickVariantChange, problemKey, searchWord, stepLabel, stepVerdict, strategiesFor, STRATEGIES, validateJourneys,
} from "../scripts/qa/journeys-walk.mjs";

test("steps: one action each, with what that action needs", () => {
  assert.deepEqual(parseStep({ click: ".size-guide" }), { kind: "click", arg: ".size-guide" });
  assert.deepEqual(parseStep({ type: "input[name=q]", text: "shorts" }), { kind: "type", arg: "input[name=q]", text: "shorts" });
  assert.deepEqual(parseStep({ wait: 500 }), { kind: "wait", arg: 500 });
  assert.deepEqual(parseStep({ expectCartCount: 0 }), { kind: "expectCartCount", arg: 0 });
  assert.match(parseStep({ click: "a", hover: "b" }).error, /one action per step/);
  assert.match(parseStep({ tap: "a" }).error, /no action/);
  assert.match(parseStep({ type: "input" }).error, /needs "text"/);
  assert.match(parseStep({ select: "select" }).error, /needs "value"/);
  assert.match(parseStep({ goto: "https://elsewhere.com" }).error, /starting with \//);
  assert.match(parseStep({ wait: 60000 }).error, /up to 30000/);
  assert.match(parseStep({ expectCartCount: 1.5 }).error, /whole number/);
  assert.match(parseStep({ click: "a", text: "x" }).error, /does not take text/);
  assert.match(parseStep("click a").error, /must be an object/);
});

test("step labels read as plain English", () => {
  assert.equal(stepLabel(parseStep({ type: "#q", text: "fins" })), 'type "fins" into #q');
  assert.equal(stepLabel(parseStep({ expectText: "Thanks" })), 'the page says "Thanks"');
  assert.equal(stepLabel(parseStep({ expectCartCount: 2 })), "the cart holds 2");
  assert.equal(stepLabel({ ...parseStep({ click: ".x" }), name: "open the size guide" }), "open the size guide");
});

test("journeys.json: a good file passes and fills in the defaults", () => {
  const v = validateJourneys({
    skip: { drawer: "the nav is always shown, there is no phone menu" },
    selectors: { addToCart: "#buy", cartCount: [".bag-count", ".bag"] },
    journeys: [{ name: "Size guide opens", steps: [{ goto: "/products/a" }, { click: ".size-guide" }, { expectVisible: ".size-guide-modal" }] }],
  });
  assert.deepEqual(v.errors, []);
  assert.deepEqual(v.journeys[0].at, ["desktop", "phone"]);
  assert.equal(v.journeys[0].submit, false);
  assert.equal(v.skip.drawer.length > 5, true);
  assert.deepEqual(validateJourneys(undefined), { errors: [], journeys: [], skip: {}, selectors: {}, customers: [] });
});

test("journeys.json: every mistake is named, and nothing runs", () => {
  const v = validateJourneys({
    skips: {},
    skip: { search: "", basket: "it has none at all" },
    selectors: { buyButton: "#buy", addToCart: 3 },
    journeys: [
      { name: "A", at: "tablet", steps: [{ click: "a" }] },
      { name: "A", steps: [{ click: "a" }] },
      { name: "cart", steps: [{ click: "a" }] },
      { steps: [] },
      { name: "Newsletter", steps: [{ type: "#email", text: "test@example.com" }, { submit: "#newsletter" }] },
    ],
  });
  const all = v.errors.join("\n");
  for (const re of [/unknown key "skips"/, /"search" needs a reason/, /"basket" is not a built-in/, /"buyButton" is not a role/, /"addToCart" takes a selector/,
    /at must be desktop, phone or both/, /the name is already used/, /needs a name/, /needs a list of steps/, /a submit step needs "submit": true/]) assert.match(all, re);
  assert.deepEqual(v.skip, {});
  assert.deepEqual(v.selectors, {});
});

test("journeys.json: submit is allowed only on a journey that says so", () => {
  const v = validateJourneys({ journeys: [{ name: "Test sign-up", submit: true, at: "desktop", steps: [{ type: "#email", text: "test@example.com" }, { submit: "#newsletter" }] }] });
  assert.deepEqual(v.errors, []);
  assert.equal(v.journeys[0].submit, true);
  assert.deepEqual(v.journeys[0].at, ["desktop"]);
});

test("selectors: a brand's own come first, then the kit's, each once", () => {
  const list = strategiesFor("addToCart", { addToCart: ["#buy", 'button[name="add"]'] });
  assert.deepEqual(list.slice(0, 2), ["#buy", 'button[name="add"]']);
  assert.equal(list.filter((s) => s === 'button[name="add"]').length, 1);
  assert.deepEqual(strategiesFor("addToCart"), STRATEGIES.addToCart);
  assert.deepEqual(strategiesFor("cartCount", { cartCount: ".bag" })[0], ".bag");
  assert.deepEqual(strategiesFor("nothing"), []);
  // Shopify's own conventions come before guesses at class names
  assert.ok(STRATEGIES.addToCart[0].includes("/cart/add"));
  assert.ok(STRATEGIES.filterOption[0].includes('name^="filter."'));
});

test("verdict: passes live and fails the preview is a FAIL; fails both is listed only", () => {
  assert.equal(stepVerdict("pass", "pass"), "pass");
  assert.equal(stepVerdict("pass", "fail"), "FAIL");
  assert.equal(stepVerdict("fail", "fail"), "live-too");
  assert.equal(stepVerdict("fail", "pass"), "pass");
  assert.equal(stepVerdict("pass", "notfound"), "FAIL");
  assert.equal(stepVerdict("notfound", "notfound"), "notfound");
  assert.equal(stepVerdict("pass", "none"), "FAIL");
  assert.equal(stepVerdict("none", "none"), "none");
  assert.equal(stepVerdict("pass", "error"), "notchecked");
  assert.equal(stepVerdict("pass", "skipped"), "notreached");
});

test("verdict: with no live site to compare (not on Shopify yet), the preview is judged on its own", () => {
  assert.equal(stepVerdict("fail", "fail", { liveComparable: false }), "FAIL");
  assert.equal(stepVerdict("error", "fail"), "FAIL");
  assert.equal(stepVerdict(undefined, "pass", { liveComparable: false }), "pass");
});

test("a journey's steps line up by name; a step live has and the preview lacks is a FAIL", () => {
  const live = { steps: [{ name: "Tops opens", status: "pass" }, { name: "Shorts opens", status: "pass" }] };
  const preview = { steps: [{ name: "Tops opens", status: "pass" }] };
  const rows = compareJourney(live, preview);
  assert.deepEqual(rows.map((r) => [r.name, r.outcome]), [["Tops opens", "pass"], ["Shorts opens", "FAIL"]]);
  assert.match(rows[1].detail, /not on the preview/);
});

test("after a preview step fails, the steps it never reached are not counted again", () => {
  const live = { steps: [{ name: "add", status: "pass" }, { name: "count", status: "pass" }, { name: "remove", status: "pass" }] };
  const preview = { steps: [{ name: "add", status: "fail", detail: "pressed, and /cart.js still holds nothing" }] };
  assert.deepEqual(compareJourney(live, preview).map((r) => r.outcome), ["FAIL", "notreached", "notreached"]);
});

test("a live run that could not be checked leaves the preview judged alone", () => {
  const live = { steps: [{ name: "the journey", status: "error" }] };
  const preview = { steps: [{ name: "add", status: "fail" }] };
  const rows = compareJourney(live, preview);
  assert.equal(rows.find((r) => r.name === "add").outcome, "FAIL");
});

test("new problems: only what the preview has and live never had, ignoring domains, ids and line numbers", () => {
  const origins = ["https://shop.example.com"];
  const live = [{ kind: "JS error", text: "Cannot read properties of null (reading 'x') at https://shop.example.com/cdn/theme.js?v=12345:10:20" }, { kind: "404 from", text: "GET /products/a/1234567.json" }];
  const preview = [
    { kind: "JS error", text: "Cannot read properties of null (reading 'x') at https://shop.example.com/cdn/theme.js?v=99999:11:3" },
    { kind: "404 from", text: "GET /products/a/7654321.json" },
    { kind: "JS error", text: "cartDrawer is not defined" },
    { kind: "JS error", text: "cartDrawer is not defined" },
    { kind: "500 from", text: "POST /cart/change.js" },
  ];
  assert.deepEqual(newProblems(live, preview, origins), ["JS error: cartDrawer is not defined", "500 from: POST /cart/change.js"]);
  assert.deepEqual(newProblems(live, [], origins), []);
  assert.equal(problemKey({ kind: "console error", text: "a\nstack line" }), "console error: a");
});

test("form sends are blocked unless the journey says submit; add to cart and checkout are not form sends", () => {
  assert.ok(isFormSend({ url: "https://shop.example.com/contact", method: "POST" }));
  assert.ok(isFormSend({ url: "https://shop.example.com/account/register", method: "POST" }));
  assert.ok(isFormSend({ url: "https://a.klaviyo.com/client/subscriptions/?company_id=x", method: "POST" }));
  assert.ok(isFormSend({ url: "https://a.klaviyo.com/client/back-in-stock-subscriptions/", method: "POST" }));
  assert.ok(isFormSend({ url: "https://shop.example.com/", method: "POST", postData: "form_type=customer&contact%5Bemail%5D=x" }));
  assert.ok(!isFormSend({ url: "https://shop.example.com/contact", method: "GET" }));
  assert.ok(!isFormSend({ url: "https://shop.example.com/cart/add.js", method: "POST", postData: "form_type=product&id=1" }));
  assert.ok(!isFormSend({ url: "https://shop.example.com/cart", method: "POST", postData: "checkout=" }));
  assert.ok(!isFormSend({ url: "https://shop.example.com/cart/clear.js", method: "POST" }));
});

test("analytics and ad beacons are blocked, the store's own pages and scripts are not", () => {
  for (const u of ["https://www.google-analytics.com/g/collect?v=2", "https://region1.analytics.google.com/g/collect", "https://www.facebook.com/tr/?id=1&ev=AddToCart",
    "https://shop.example.com/.well-known/shopify/monorail/unstable/produce_batch", "https://a.klaviyo.com/client/events/?company_id=x", "https://analytics.tiktok.com/api/v2/pixel"]) assert.ok(isTracking(u), u);
  for (const u of ["https://shop.example.com/cart.js", "https://www.googletagmanager.com/gtm.js?id=GTM-X", "https://connect.facebook.net/en_US/fbevents.js", "https://shop.example.com/collections/all"]) assert.ok(!isTracking(u), u);
});

test("a word to search for comes from the first product title", () => {
  assert.equal(searchWord("The High Waist Bike Shorts"), "high");
  assert.equal(searchWord("Néoprène Wetsuit 3mm"), "neoprene");
  assert.equal(searchWord("XL"), null);
});

test("variant change: the nearest in-stock variant, and the nearest sold-out one", () => {
  const v = (id, o1, o2, available, price = 5000) => ({ id, option1: o1, option2: o2, option3: null, available, price });
  const product = { variants: [v(1, "Black", "S", true), v(2, "Black", "M", true, 5500), v(3, "Red", "S", true), v(4, "Black", "L", false), v(5, "Red", "L", false)] };
  const p = pickVariantChange(product, "1");
  assert.equal(p.from.id, 1);
  assert.equal(p.to.id, 2); // one option changed, and a different price shows the price really moved
  assert.equal(p.soldOut.id, 4);
  assert.equal(pickVariantChange(product, null).from.id, 1);
  assert.equal(pickVariantChange({ variants: [v(1, "S", null, true)] }, 1).to, null);
});

test("products to test: two variants in stock, a sold-out one preferred; and one to buy", () => {
  const p = (handle, avail) => ({ handle, variants: avail.map((a, i) => ({ id: i + 1, available: a })) });
  const r = pickProducts([p("single", [true]), p("two", [true, true]), p("mixed", [true, true, false])]);
  assert.equal(r.variantProduct.handle, "mixed");
  assert.equal(r.buy.handle, "single");
  assert.equal(r.buyVariant.id, 1);
  assert.equal(pickProducts([p("none", [false])]).buy, null);
});

test("prices: the amount is found in any format the theme shows", () => {
  assert.ok(moneyMatches("$89.95 AUD", 8995));
  assert.ok(moneyMatches("Sale price $64.00 Regular price $80.00", 6400));
  assert.ok(moneyMatches("$1,299.00", 129900));
  assert.ok(moneyMatches("1.299,00 €", 129900));
  assert.ok(moneyMatches("From $90", 9000));
  assert.ok(!moneyMatches("$89.95", 9995));
  assert.ok(!moneyMatches("", 100));
});

test("cart counts: a number in the bubble, empty means none", () => {
  assert.equal(cartCountFrom("3"), 3);
  assert.equal(cartCountFrom("Cart, 12 items"), 12);
  assert.equal(cartCountFrom(""), 0);
  assert.equal(cartCountFrom(null), 0);
});

test("the kit's journeys.json.example is a valid file", async (t) => {
  const { existsSync, readFileSync } = await import("node:fs");
  const file = new URL("../journeys.json.example", import.meta.url);
  if (!existsSync(file)) return t.skip("only in the kit itself");
  assert.deepEqual(validateJourneys(JSON.parse(readFileSync(file, "utf8"))).errors, []);
});

test("gift cards are never the product a journey tests", () => {
  const p = (handle, avail, product_type = "") => ({ handle, product_type, variants: avail.map((a, i) => ({ id: i + 1, available: a })) });
  const r = pickProducts([p("store-gift-card", [true, true]), p("e-voucher", [true, true], "Gift Card"), p("radio", [true, true])]);
  assert.equal(r.variantProduct.handle, "radio");
  assert.equal(r.buy.handle, "radio");
});

test("sign-up pop-up apps are kept from loading; the store's own scripts are not", () => {
  for (const u of ["https://static.klaviyo.com/onsite/js/klaviyo.js?company_id=X", "https://static.klaviyo.com/onsite/js/fender_analytics.js", "https://widget.privy.com/assets/widget.js", "https://cdn.attn.tv/x/dtag.js"]) assert.ok(isPopupApp(u), u);
  for (const u of ["https://shop.example.com/cdn/shop/t/1/assets/theme.js", "https://shop.example.com/cart.js", "https://www.googletagmanager.com/gtm.js"]) assert.ok(!isPopupApp(u), u);
});

// A bot check is the store limiting this computer, not a broken page. "Enter shows results on /search"
// FAILed with "shows no products" while its picture was the bot check ("Your connection needs to be
// verified before you can proceed", a full deploy, 2 Dec 2026): Enter navigates by a key press, and
// only ctx.goto looked for the bot check.
import { readFileSync } from "node:fs";
import { botCheckSignals, makeCtx } from "../scripts/qa/journeys-walk.mjs";
import { showsBotCheck } from "../scripts/qa/pace.mjs";

const fixture = (name) => readFileSync(new URL(`./fixtures/bot-check/${name}`, import.meta.url), "utf8");
// What botCheckSignals reads in the browser, from the fixture's markup.
function fakeDocument(html) {
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const body = (html.match(/<body[^>]*>([\s\S]*)<\/body>/i) || [])[1] || "";
  const innerText = body.replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return { title, body: { innerText }, documentElement: { outerHTML: html } };
}
// A page whose evaluate runs the walk's own in-page function against the fixture.
function fakePage(html) {
  return {
    url: () => "https://shop.example.com/search?q=tent",
    evaluate: async (fn, ...args) => {
      const before = globalThis.document;
      globalThis.document = fakeDocument(html);
      try { return fn(...args); } finally { globalThis.document = before; }
    },
    screenshot: async () => {},
  };
}
const signalsOf = (name) => fakePage(fixture(name)).evaluate(botCheckSignals);
const searchCtx = (name) => makeCtx({ page: fakePage(fixture(name)), base: new URL("https://shop.example.com/"), target: "live", viewport: "desktop", data: {}, selectors: {} });
const noProducts = async () => ({ status: "fail", detail: "/search?q=tent shows no products" });

test("bot check: Cloudflare's challenge page and Shopify's verify page are bot checks", async () => {
  assert.equal(showsBotCheck(await signalsOf("cloudflare-challenge.html")), true);
  assert.equal(showsBotCheck(await signalsOf("shopify-verify.html")), true, "from its text alone; the title is the shop's");
  assert.equal(showsBotCheck({ title: "Verifying your connection..." }), true);
  assert.equal(showsBotCheck({ html: '<script>window._cf_chl_opt={cType:"managed"}</script>' }), true);
});

test("bot check: a store page with loading text, Cloudflare's detection script or 'verify' in its copy is not one", async () => {
  assert.equal(showsBotCheck(await signalsOf("search-no-results.html")), false);
  assert.equal(showsBotCheck({ title: "Search: just a moment, tents | Example Store", text: "Verify you are human? Our team reviews every order." }), false);
  assert.equal(showsBotCheck({}), false);
});

test("a step that fails on the bot check page is NOT CHECKED with the reason, never a FAIL", async () => {
  for (const name of ["cloudflare-challenge.html", "shopify-verify.html"]) {
    const ctx = searchCtx(name);
    await assert.rejects(ctx.step("Enter shows results on /search", noProducts), (e) => e.notChecked === true && /bot check/.test(e.message), name);
    assert.deepEqual(ctx.steps, [], `${name}: no fail recorded`);
  }
  const thrown = searchCtx("cloudflare-challenge.html");
  await assert.rejects(thrown.step("Enter shows results on /search", async () => { throw new Error("no product grid"); }), (e) => e.notChecked === true);
});

test("a real search page with no results still FAILs", async () => {
  const ctx = searchCtx("search-no-results.html");
  assert.equal(await ctx.step("Enter shows results on /search", noProducts), false);
  assert.deepEqual(ctx.steps.map((s) => [s.status, s.detail]), [["fail", "/search?q=tent shows no products"]]);
  const passed = searchCtx("cloudflare-challenge.html");
  assert.equal(await passed.step("a passing step", async () => ({ status: "pass" })), true, "a pass is never second-guessed");
});

test("guests sent to the login page on live and on the preview: the store is login-only", () => {
  const gate = guestLoginGate({ live: "https://shop.test/account/login", preview: "https://shop.test/en-au/account/login?return_url=%2F" });
  assert.ok(gate);
  assert.equal(gate.length, 2);
});

test("only the preview, or only live, sent to the login page is not a login-only store", () => {
  assert.equal(guestLoginGate({ live: "https://shop.test/", preview: "https://shop.test/account/login" }), null, "the preview alone is a defect of the build");
  assert.equal(guestLoginGate({ live: "https://shop.test/account/login", preview: "https://shop.test/?preview_theme_id=2" }), null);
});

test("a public store, the password page, or a homepage that did not load is not a login-only store", () => {
  assert.equal(guestLoginGate({ live: "https://shop.test/", preview: "https://shop.test/?preview_theme_id=2" }), null);
  assert.equal(guestLoginGate({ live: "https://shop.test/password", preview: "https://shop.test/password" }), null);
  assert.equal(guestLoginGate({ live: "", preview: "https://shop.test/account/login" }), null);
  assert.equal(guestLoginGate({}), null);
});
