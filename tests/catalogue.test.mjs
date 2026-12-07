// The catalogue every walk shares (scripts/qa/catalogue.mjs), without a store.
//
// On 4 Dec 2026 a store's storefront refused products.json within minutes of every run, so the
// carry-over could never read its catalogue and QA could never pass. The Admin API has the same
// products without the bot check; the storefront is the fallback for a computer with no store auth.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminCatalogue, adminProduct, catalogueNote, readCatalogue, slimProduct } from "../scripts/qa/catalogue.mjs";
import { pickStatePages } from "../scripts/qa/page-list.mjs";
import { pickProducts } from "../scripts/qa/journeys-walk.mjs";
import { productCount } from "../scripts/qa/carryover-walk.mjs";

const variant = (id, o, extra = {}) => ({ legacyResourceId: String(id), title: o.join(" / "), price: "29.95", compareAtPrice: null, availableForSale: true, selectedOptions: o.map((value) => ({ value })), ...extra });
const node = (h, variants = [variant(1, ["Red"])]) => ({ handle: h, title: `T ${h}`, vendor: "V", productType: "Radio", tags: ["local-only"], options: [{ name: "Colour", values: ["Red", "Blue"] }], variants: { nodes: variants } });
const fakeAdmin = (products, collections = [{ handle: "empty", productsCount: { count: 0 } }]) => {
  const calls = [];
  const run = (q) => {
    calls.push(q);
    if (q.includes("collections(")) return { collections: { pageInfo: { hasNextPage: false }, nodes: collections } };
    const n = calls.filter((c) => c.includes("products(")).length - 1;
    return { products: { pageInfo: { hasNextPage: n < products.length - 1, endCursor: `c${n + 1}` }, nodes: products[n] } };
  };
  return { run, calls };
};
const tmpFile = () => join(mkdtempSync(join(tmpdir(), "catalogue-")), "catalogue.json");

test("an Admin API product reads like a products.json product", () => {
  const p = adminProduct(node("a", [variant(11, ["Red", "S"]), variant(12, ["Blue", "S"], { availableForSale: false, compareAtPrice: "39.95" }), variant(13, ["Blue", "M"], { compareAtPrice: "0.00" })]));
  assert.equal(p.product_type, "Radio");
  assert.deepEqual(p.variants[0], { id: 11, title: "Red / S", price: "29.95", compare_at_price: null, available: true, option1: "Red", option2: "S", option3: null });
  assert.equal(p.variants[1].available, false);
  assert.equal(p.variants[1].compare_at_price, "39.95");
  assert.equal(p.variants[2].compare_at_price, null, "a 0.00 compare-at price is no sale");
  assert.deepEqual(slimProduct(p), p);
});

test("the Admin API is read page by page: active products on the online store, and published collections", () => {
  const { run, calls } = fakeAdmin([[node("a"), node("b")], [node("c")]]);
  const r = adminCatalogue(run);
  assert.equal(r.ok, true);
  assert.equal(r.from, "admin");
  assert.deepEqual(r.products.map((p) => p.handle), ["a", "b", "c"]);
  assert.deepEqual(r.collections, [{ handle: "empty", products_count: 0 }]);
  assert.match(calls[0], /status:active AND published_status:published/);
  assert.match(calls[1], /after: "c1"/);
  assert.match(calls[2], /collections\(first: 250, query: "published_status:published"/);
  assert.equal(productCount("tag:local-only", r.products), 3);
});

test("what the walks pick works the same from the Admin API", () => {
  const sale = node("on-sale", [variant(21, ["Red"], { compareAtPrice: "49.95" })]);
  const gone = node("sold-out", [variant(31, ["Red"], { availableForSale: false })]);
  const multi = node("two-colours", [variant(41, ["Red"]), variant(42, ["Blue"])]);
  const { products, collections } = adminCatalogue(fakeAdmin([[sale, gone, multi]]).run);
  const pages = pickStatePages(products, collections).map((p) => p.path);
  for (const p of ["/products/on-sale", "/products/sold-out", "/products/two-colours", "/collections/empty"]) assert.ok(pages.includes(p), p);
  const picked = pickProducts(products);
  assert.equal(picked.variantProduct.handle, "two-colours");
  assert.equal(typeof picked.buyVariant.id, "number");
});

test("an Admin API that cannot be read is a miss with a reason, never an empty catalogue", () => {
  assert.deepEqual(adminCatalogue(() => { throw new Error("no store auth\nmore"); }), { ok: false, miss: "no store auth" });
  const empty = adminCatalogue(() => null);
  assert.equal(empty.ok, false);
  assert.match(empty.miss, /store auth/);
});

test("the catalogue is read once and kept for this store; --fresh or another store reads again", async () => {
  const file = tmpFile();
  const a = fakeAdmin([[node("a")]]);
  const first = await readCatalogue({ store: "acme.myshopify.com", file, run: a.run });
  assert.equal(first.from, "admin");
  assert.equal(existsSync(file), true);
  const n = a.calls.length;
  const again = await readCatalogue({ store: "acme.myshopify.com", file, run: a.run });
  assert.equal(a.calls.length, n, "kept copy used");
  assert.deepEqual(again.products, first.products);
  await readCatalogue({ store: "acme.myshopify.com", file, run: a.run, fresh: true });
  assert.ok(a.calls.length > n, "fresh reads again");
  const b = fakeAdmin([[node("b")]]);
  assert.deepEqual((await readCatalogue({ store: "example.myshopify.com", file, run: b.run })).products.map((p) => p.handle), ["b"]);
});

test("without store auth the storefront is read, from the first address that answers, and the run says how to fix it", async () => {
  const file = tmpFile();
  const asked = [];
  const fetchJson = async (url) => {
    asked.push(url);
    if (url.startsWith("https://live.example")) return { miss: "the store answered HTTP 429" };
    if (url.includes("/products.json")) return { json: { products: [{ handle: "x", title: "X", product_type: "Radio", tags: [], variants: [{ id: 5, available: true, price: "1.00" }] }] } };
    return { json: { collections: [{ handle: "all", products_count: 1 }] } };
  };
  const cat = await readCatalogue({ store: "acme.myshopify.com", file, bases: [{ base: "https://live.example" }, { base: "https://acme.myshopify.com", cookie: "c=1" }], run: () => { throw new Error("no store auth"); }, fetchJson });
  assert.equal(cat.ok, true);
  assert.equal(cat.from, "storefront");
  assert.equal(cat.base, "https://acme.myshopify.com");
  assert.equal(cat.products[0].variants[0].id, 5);
  assert.match(catalogueNote(cat, "acme.myshopify.com"), /shopify store auth --store acme\.myshopify\.com --scopes read_products,read_content/);
  assert.equal(catalogueNote({ ok: true, from: "admin" }, "x"), "");
});

test("a catalogue nobody could read is NOT CHECKED with both reasons, and is never kept", async () => {
  const file = tmpFile();
  const cat = await readCatalogue({ store: "acme.myshopify.com", file, bases: [{ base: "https://live.example" }], run: () => null, fetchJson: async () => ({ miss: "the store answered HTTP 429" }) });
  assert.equal(cat.ok, false);
  assert.match(cat.miss, /Admin API could not be read .*store auth.*429/);
  assert.equal(existsSync(file), false);
});

test("a refused collections.json is a refused catalogue, never an empty list of collections", async () => {
  const file = tmpFile();
  const fetchJson = async (url) => url.includes("/collections.json") ? { miss: "the store answered HTTP 429" } : { json: { products: [] } };
  const cat = await readCatalogue({ store: "acme.myshopify.com", file, bases: [{ base: "https://live.example" }], run: () => null, fetchJson });
  assert.equal(cat.ok, false);
  assert.match(cat.miss, /collections\.json: the store answered HTTP 429/);
  assert.equal(existsSync(file), false);
});

test("a copy from the storefront gives way to the Admin API once it answers; without a store nothing is kept", async () => {
  const file = tmpFile();
  const fetchJson = async (url) => url.includes("/products.json") ? { json: { products: [{ handle: "old", variants: [] }] } } : { json: { collections: [] } };
  const sf = await readCatalogue({ store: "acme.myshopify.com", file, bases: [{ base: "https://live.example" }], run: () => null, fetchJson });
  assert.equal(sf.from, "storefront");
  const stillNoAuth = await readCatalogue({ store: "acme.myshopify.com", file, run: () => null, fetchJson: async () => { throw new Error("storefront read again"); } });
  assert.equal(stillNoAuth.from, "storefront", "the kept storefront copy is used while the Admin API still cannot be read");
  const admin = await readCatalogue({ store: "acme.myshopify.com", file, run: fakeAdmin([[node("new")]]).run });
  assert.equal(admin.from, "admin");
  assert.deepEqual(admin.products.map((p) => p.handle), ["new"]);
  const noStore = tmpFile();
  await readCatalogue({ store: undefined, file: noStore, bases: [{ base: "https://live.example" }], fetchJson });
  assert.equal(existsSync(noStore), false);
});

test("the Admin API catalogue knows which template each product, collection and page uses", () => {
  const products = [[{ ...node("plain"), templateSuffix: null }, { ...node("quick"), templateSuffix: "quick" }]];
  const pages = [{ handle: "about", templateSuffix: "about" }, { handle: "contact", templateSuffix: "" }];
  const { run, calls } = fakeAdmin(products, [{ handle: "all", productsCount: { count: 3 }, templateSuffix: "wide" }]);
  const withPages = (q) => (q.includes("pages(") ? { pages: { pageInfo: { hasNextPage: false }, nodes: pages } } : run(q));
  const r = adminCatalogue(withPages);
  assert.deepEqual(r.templates, { product: { plain: "", quick: "quick" }, collection: { all: "wide" }, page: { about: "about", contact: "" } });
  assert.match(calls[0], /templateSuffix/);
  assert.deepEqual(r.collections, [{ handle: "all", products_count: 3 }], "the collections the walks read keep their shape");
  const noPages = adminCatalogue(fakeAdmin(products).run);
  assert.equal(noPages.ok, true, "a store auth without read_content still reads products");
  assert.equal(noPages.templates.page, null, "pages it could not read are unknown, never empty");
});
