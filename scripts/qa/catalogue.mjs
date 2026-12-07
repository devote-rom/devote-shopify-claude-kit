// The store's products and collections, for every walk that picks or counts products: read once
// from the Admin API, kept for 6 hours in parity/catalogue.json, shared by the carry-over walk, the
// journeys walk and npm run pages.
//
// Exists because the walks each read the storefront's public products.json, and Shopify limits that
// far sooner than pages: on 4 Dec 2026 one store refused it within minutes of every run, on two
// connections, and QA could never pass. The Admin API answers the same question without a bot check
// and with exact stock and prices. It needs `shopify store auth` once per store on each computer:
//
//   shopify store auth --store <store>.myshopify.com --scopes read_products,read_content
//
// `node scripts/qa/catalogue.mjs` reads it fresh and says where it came from; setup runs it, and
// exits 1 until the Admin API answers. Without it, the storefront's products.json and collections.json are read instead, as before,
// and the walks say the Admin API could not be read.
//
// Products come back in the products.json shape the walks already read (product_type, variants
// with id, price, compare_at_price, available, option1..3), cut to the fields they use.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execCli, isMain } from "../platform.mjs";
import { deployTarget } from "../approval.mjs";
import { executeData } from "../shopify-json.mjs";
import { pacedFetch, THROTTLED_MESSAGE, CATALOGUE_THROTTLED_MESSAGE } from "./pace.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const CATALOGUE_FILE = join(ROOT, "parity", "catalogue.json");
export const CATALOGUE_HOURS = 6;
export const AUTH_COMMAND = (store) => `shopify store auth --store ${store} --scopes read_products,read_content`;
// 10,000 products, like the storefront read. A page of 250 products with up to 100 variants each is
// within what Shopify allows one query (checked on a live store, Dec 2026).
const PAGES = 40;
const PER_PAGE = 250;
const VARIANTS = 100;

/** A products.json product cut to the fields the walks read. */
export function slimProduct(p) {
  return {
    handle: p.handle, title: p.title, vendor: p.vendor, product_type: p.product_type, tags: p.tags || [],
    options: (p.options || []).map((o) => ({ name: o.name, values: o.values || [] })),
    variants: (p.variants || []).map((v) => ({
      id: v.id, title: v.title, price: v.price, compare_at_price: v.compare_at_price ?? null, available: v.available,
      option1: v.option1 ?? null, option2: v.option2 ?? null, option3: v.option3 ?? null,
    })),
  };
}

/** One Admin API product in the same shape. */
export function adminProduct(n) {
  return slimProduct({
    ...n, product_type: n.productType,
    variants: (n.variants?.nodes || []).map((v) => {
      const o = (v.selectedOptions || []).map((s) => s.value);
      return {
        id: Number(v.legacyResourceId), title: v.title, price: v.price, available: v.availableForSale,
        compare_at_price: v.compareAtPrice && Number(v.compareAtPrice) > 0 ? v.compareAtPrice : null,
        option1: o[0] ?? null, option2: o[1] ?? null, option3: o[2] ?? null,
      };
    }),
  });
}

/**
 * Every active product on the online store, and every published collection, from the Admin API.
 * run(query) returns the query's data or throws. { ok, from, products, collections, capped, miss, templates }
 * templates: { product: { handle: suffix }, collection: {...}, page: {...} or null }, the alternate
 * template each one is assigned ("" for the default), so deploy --scoped can prove a page in
 * design/template-pages.json uses the template it is named for. Pages need read_content; without it
 * page is null (unknown), and products and collections still read.
 */
export function adminCatalogue(run) {
  const products = [], collections = [];
  const templates = { product: {}, collection: {}, page: null };
  let capped = true;
  const filter = { products: `, query: "status:active AND published_status:published"`, collections: `, query: "published_status:published"`, pages: "" };
  const page = (field, nodes, after) => `{ ${field}(first: ${PER_PAGE}${filter[field]}${after ? `, after: ${JSON.stringify(after)}` : ""}) { pageInfo { hasNextPage endCursor } nodes { ${nodes} } } }`;
  const read = (field, nodes, into, map) => {
    let after = null;
    for (let i = 0; i < PAGES; i++) {
      const data = run(page(field, nodes, after))?.[field];
      if (!data || !Array.isArray(data.nodes)) throw new Error("no shopify store auth on this store, or it lacks read_products");
      into.push(...data.nodes.map(map));
      if (!data.pageInfo?.hasNextPage) return false;
      after = data.pageInfo.endCursor;
    }
    return true;
  };
  try {
    capped = read("products", `handle templateSuffix title vendor productType tags options { name values } variants(first: ${VARIANTS}) { nodes { legacyResourceId title price compareAtPrice availableForSale selectedOptions { value } } }`, products, (n) => { templates.product[n.handle] = n.templateSuffix || ""; return adminProduct(n); });
    read("collections", "handle templateSuffix productsCount { count }", collections, (c) => { templates.collection[c.handle] = c.templateSuffix || ""; return { handle: c.handle, products_count: c.productsCount?.count ?? null }; });
  } catch (e) {
    return { ok: false, miss: String(e.message || e).split("\n")[0] };
  }
  try {
    const pages = {};
    if (!read("pages", "handle templateSuffix", [], (n) => { pages[n.handle] = n.templateSuffix || ""; })) templates.page = pages;
  } catch {}
  return { ok: true, from: "admin", products, collections, capped, templates };
}

/**
 * The storefront's products.json and collections.json, from the first base that answers.
 * bases: [{ base, cookie }]. { ok, from, base, products, collections, capped, miss }
 */
export async function storefrontCatalogue(bases, { fetchJson = paced } = {}) {
  let miss = "";
  for (const { base, cookie = "" } of bases) {
    const products = [];
    let capped = true, failed = null;
    for (let page = 1; page <= PAGES; page++) {
      const got = await fetchJson(`${base}/products.json?limit=${PER_PAGE}&page=${page}`, cookie);
      if (got.miss) { failed = got.miss; break; }
      const list = got.json?.products;
      if (!Array.isArray(list)) { failed = "it did not answer with JSON"; break; }
      products.push(...list.map(slimProduct));
      if (list.length < PER_PAGE) { capped = false; break; }
    }
    if (failed) { miss = `${base}/products.json: ${failed}`; continue; }
    const c = await fetchJson(`${base}/collections.json?limit=250`, cookie);
    // A refused collections read is a refused catalogue: kept as empty, it would read as "no empty collection".
    if (c.miss || !Array.isArray(c.json?.collections)) { miss = `${base}/collections.json: ${c.miss || "it did not answer with JSON"}`; continue; }
    const collections = c.json.collections.map((x) => ({ handle: x.handle, products_count: x.products_count ?? null }));
    return { ok: true, from: "storefront", base, products, collections, capped };
  }
  return { ok: false, miss: miss || "no storefront address to read" };
}

async function paced(url, cookie) {
  try {
    const r = await pacedFetch(url, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (Devote catalogue)", ...(cookie ? { cookie } : {}) } });
    if (!r.ok) return { miss: `the store answered HTTP ${r.status}` };
    if (/\/password$/.test(new URL(r.url).pathname)) return { miss: "the store showed its password page" };
    return { json: await r.json() };
  } catch (e) {
    return { miss: e.throttled ? (e.catalogue ? CATALOGUE_THROTTLED_MESSAGE : THROTTLED_MESSAGE) : `the request failed (${e.cause?.code || e.message})` };
  }
}

/**
 * The catalogue: the copy in parity/catalogue.json when it is for this store and under 6 hours old,
 * otherwise the Admin API, otherwise the storefront. Only a full read for a named store is kept.
 * A copy from the storefront gives way to the Admin API as soon as that answers (after someone runs
 * shopify store auth), so the walks stop saying it could not be read.
 * { ok, from, products, collections, capped, miss, adminMiss }
 */
export async function readCatalogue({ store, bases = [], fresh = false, file = CATALOGUE_FILE, now = Date.now(), run, fetchJson } = {}) {
  let kept = null;
  if (store && !fresh && existsSync(file) && now - statSync(file).mtimeMs < CATALOGUE_HOURS * 3600e3) {
    try { const k = JSON.parse(readFileSync(file, "utf8")); if (k.store === store && k.ok) kept = k; } catch {}
  }
  if (kept?.from === "admin") return kept;
  let adminMiss = "no store given";
  let got = null;
  if (store) {
    run ??= (q) => executeData(execCli("shopify", ["store", "execute", "--store", store, "--json", "--query", q], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }));
    const admin = adminCatalogue(run);
    if (admin.ok) got = admin; else adminMiss = admin.miss;
  }
  if (!got && kept) return { ...kept, adminMiss };
  if (!got) {
    const sf = await storefrontCatalogue(bases, fetchJson ? { fetchJson } : {});
    got = sf.ok ? { ...sf, adminMiss } : { ok: false, miss: `the Admin API could not be read (${adminMiss}), and the storefront refused too (${sf.miss})`, adminMiss };
  }
  if (got.ok && store) {
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ ...got, store, at: new Date(now).toISOString() })); } catch {}
  }
  return got;
}

/** What to print about where the catalogue came from: a line when the Admin API could not be read, else nothing. */
export function catalogueNote(cat, store) {
  if (!cat?.ok || cat.from !== "storefront") return "";
  return `NOTE  the product catalogue came from the storefront's products.json, because the Admin API could not be read (${cat.adminMiss}). Shopify limits products.json quickly; run this once so the walks read the Admin API instead: ${AUTH_COMMAND(store)}`;
}

if (isMain(import.meta.url)) {
  const t = deployTarget();
  const store = process.env.SHOPIFY_STORE || t.store;
  const domain = process.env.SHOP_DOMAIN || t.domain;
  if (!store) { console.log("NOT CHECKED: no store. Set --store in package.json's deploy script."); process.exit(1); }
  const cat = await readCatalogue({ store, bases: domain ? [{ base: `https://${domain}` }] : [], fresh: true });
  if (!cat.ok) { console.log(`NOT CHECKED: ${cat.miss}. Run: ${AUTH_COMMAND(store)}`); process.exit(1); }
  console.log(`Catalogue: ${cat.products.length}${cat.capped ? "+" : ""} products and ${cat.collections.length} collections, from ${cat.from === "admin" ? "the Admin API" : "the storefront"}. Kept in parity/catalogue.json for ${CATALOGUE_HOURS} hours.`);
  if (cat.from !== "admin") { console.log(catalogueNote(cat, store)); process.exit(1); }
}
