// Pace: every walk loads store pages through here, so a deploy never hammers a store.
//
// Exists because on 19 Nov 2026 a day of walk runs got this computer limited by Shopify on several
// client stores for hours: HTTP 429 on product, collection and search pages, then Shopify's bot
// check ("Just a moment"). One full run of the journeys walk alone loads about 100 pages. While a
// store limits an address, everyone at that address (the whole office) gets the same pages.
//
//   - page loads and fetches to one host are spaced at least WALK_PACE_MS apart (1500 by default)
//   - the first 429 or bot check on a page writes parity/.shopify-throttled; from then on every walk
//     stops loading that store's pages and reports NOT CHECKED, and deploy runs no more walks. It
//     clears itself after 30 minutes.
//   - a 429 or bot check on product data (products.json, collections.json, /products/<handle>.js)
//     writes parity/.shopify-catalogue-throttled instead, and stops only product data reads. Shopify
//     limits those much sooner than pages: on 4 Dec 2026 one store refused products.json within
//     minutes of every run, on two different connections, while its pages loaded fine, and the one
//     shared file stopped every walk for 30 minutes so QA could never pass.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const THROTTLE_FILE = join(ROOT, "parity", ".shopify-throttled");
export const CATALOGUE_THROTTLE_FILE = join(ROOT, "parity", ".shopify-catalogue-throttled");
export const THROTTLE_MINUTES = 30;
export const THROTTLED_MESSAGE = "Shopify is limiting requests from this computer; wait 30 minutes and run again";
export const CATALOGUE_THROTTLED_MESSAGE = "Shopify is limiting this computer's product data reads (products.json); pages still load. Wait 30 minutes and run again";

/**
 * Whether a request reads product data rather than a page: products.json, collections.json,
 * /collections/<handle>/products.json, /products/<handle>.js, /recommendations/products.json,
 * with or without a market's language prefix (/en-au/products.json).
 */
export function isCatalogue(url) {
  let path = "";
  try { path = new URL(String(url), "https://x.invalid").pathname; } catch { return false; }
  return /^(\/[a-z]{2}(-[a-z]{2})?)?(\/recommendations)?\/(products|collections)(\/[^/]+)*\.(json|js)$/i.test(path);
}

/** The limit file a 429 on this address writes, and the files pace() reads. */
export const limitFile = (url) => (isCatalogue(url) ? CATALOGUE_THROTTLE_FILE : THROTTLE_FILE);
const GAP = () => Number(process.env.WALK_PACE_MS ?? 1500);
const next = new Map();

/** The time to wait before the next request to this host, and the slot it takes. */
export function slot(host, now, gap, book = next) {
  const at = Math.max(now, book.get(host) || 0);
  book.set(host, at + gap);
  return at - now;
}

/** When the store last limited this computer, if within the last 30 minutes. */
export function throttled({ file = THROTTLE_FILE, now = Date.now() } = {}) {
  if (!existsSync(file)) return null;
  if (now - statSync(file).mtimeMs > THROTTLE_MINUTES * 60000) { rmSync(file, { force: true }); return null; }
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return { url: "" }; }
}

export function noteThrottle(url, why, { file = limitFile(url) } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), url: String(url), why }) + "\n");
}

export class Throttled extends Error {
  constructor(catalogue = false) { super(catalogue ? CATALOGUE_THROTTLED_MESSAGE : THROTTLED_MESSAGE); this.status = 429; this.throttled = true; this.catalogue = catalogue; }
}

/**
 * Wait for this host's turn. Throws Throttled if the store is limiting this computer: any request
 * while pages are limited, and a product data read while product data reads are limited.
 */
export async function pace(url, { pageFile = THROTTLE_FILE, catalogueFile = CATALOGUE_THROTTLE_FILE } = {}) {
  if (throttled({ file: pageFile })) throw new Throttled();
  if (isCatalogue(url) && throttled({ file: catalogueFile })) throw new Throttled(true);
  let host = "";
  try { host = new URL(url).host; } catch { return; }
  const wait = slot(host, Date.now(), GAP());
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

// Shopify's bot check page titles: "Just a moment..." and, since late 2026, "Verifying your connection...".
export const BOT_CHECK = /just a moment|verifying your connection/i;

/** Whether a loaded page is Shopify's bot check rather than the page. */
export function isBotCheck(status, title = "") {
  return status === 429 || (status === 503 && BOT_CHECK.test(title)) || new RegExp(`^(${BOT_CHECK.source})`, "i").test(title.trim());
}

// What only a bot check page says or carries: Shopify's "Your connection needs to be verified before
// you can proceed" and Cloudflare's challenge wording, and the challenge page's own script and markup.
// Cloudflare's detection script (/cdn-cgi/challenge-platform/scripts/jsd/) runs on ordinary pages too,
// so only the challenge page's orchestrate script counts.
const BOT_CHECK_TEXT = /connection needs to be verified|verify you are human by completing the action below|needs to review the security of your connection before proceeding/i;
const BOT_CHECK_MARKUP = /window\._cf_chl_opt\b|\/cdn-cgi\/challenge-platform\/h\/[a-z]\/orchestrate\/|\bid=["']challenge-(?:form|error-text|stage|running)["']/i;

/** Whether a page that loaded (its title, visible text and markup) is a bot check rather than the page. */
export function showsBotCheck({ title = "", text = "", html = "" } = {}) {
  return new RegExp(`^(${BOT_CHECK.source})`, "i").test(String(title).trim()) || BOT_CHECK_TEXT.test(text) || BOT_CHECK_MARKUP.test(html);
}

/** page.goto, paced, noting a 429 or bot check. Returns what page.goto returns, or { error }. */
export async function pacedGoto(page, url, opts) {
  await pace(url);
  const res = await page.goto(url, opts);
  const status = res?.status?.();
  let title = "";
  if (status === 429 || status === 503 || status === 200) title = await page.title().catch(() => "");
  if (isBotCheck(status, title)) { noteThrottle(url, status === 429 ? "429" : "bot check"); throw new Throttled(isCatalogue(url)); }
  return res;
}

/** fetch, paced, noting a 429. A 429 on product data limits product data reads only. */
export async function pacedFetch(url, opts) {
  await pace(String(url));
  const r = await fetch(url, opts);
  if (r.status === 429) { noteThrottle(url, "429"); throw new Throttled(isCatalogue(url)); }
  return r;
}
