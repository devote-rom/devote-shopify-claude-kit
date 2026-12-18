// Walk: Lighthouse on the preview theme against the live site, mobile and desktop.
//
// Exists because the kit's rule "Lighthouse against the preview, numbers in the PR" was a
// sentence, and on 30 Sep 2026 a rebuild went to Marcel with no speed numbers at all.
// PageSpeed Insights cannot stand in for this: it drops ?preview_theme_id and tests the live
// theme, so it reports the wrong site with full confidence.
//
// Needs network, Chrome and npx, so it is a walk, run by hand, not part of `npm run qa`.
//   PREVIEW_URL=... LIVE_URL=... npm run speed        # RUNS=3 by default
//
// Pages: the homepage, the first collection and the first product in design/seo-pages.json, or
// SPEED_PAGES (comma-separated paths). Until 1.8.0 only the homepage was measured, and a QA tester
// logged 78 slow-page findings in a year, most of them product and collection pages.
//
// Prints the median of RUNS for each page and form factor. Exits 1 when the preview is slower
// than live on score or LCP, so a worse result is the report, not a footnote. A run that
// produces no result fails loudly; it is never counted as a pass.
//
// KB counts only the files both sides load, matched by path with the theme id ignored. Chrome
// fetches the files a page preloads in its Link header as early hints, and in some Lighthouse runs
// those read 0 bytes on live, while the preview (which arrives through a redirect) read its copies
// in full. On one store that made the preview look about 350 KB heavier on every page (Dec 2026).
// A file that read 0 bytes with a body in every run on either side is left out of both, and the
// note says how many.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { landedElsewhere, liveCookie } from "./preview-session.mjs";
import { LOGIN_ONLY_EXIT, loginOnly, loginOnlyLine } from "./login-only.mjs";
import { speedPages } from "./page-list.mjs";
import { execCli, isMain } from "../platform.mjs";

/** A request's file, the same on live and preview: the page's own host dropped, the theme id and query ignored. */
function fileKey(url, pageHost) {
  const u = new URL(url);
  return (u.host === pageHost ? "" : u.host) + u.pathname.replace(/\/t\/\d+\/assets\//, "/t/_/assets/");
}

/** One Lighthouse run's bytes per file. A file whose body came with 0 bytes on the wire is a size not reported. */
export function fileSizes(report) {
  const pageHost = new URL(report.finalDisplayedUrl || report.finalUrl).host;
  const files = new Map();
  for (const q of report.audits["network-requests"].details.items) {
    if (!/^https?:/.test(q.url)) continue;
    const k = fileKey(q.url, pageHost);
    const f = files.get(k) || { bytes: 0, body: false };
    f.bytes += q.transferSize || 0;
    f.body ||= q.resourceSize > 0;
    files.set(k, f);
  }
  for (const f of files.values()) f.reported = f.bytes > 0 || !f.body;
  return files;
}

/** Each file's median over the runs that reported its size; null when no run did. */
export function sideSizes(runs) {
  const keys = new Set(runs.flatMap((r) => [...r.keys()]));
  return new Map([...keys].map((k) => {
    const seen = runs.map((r) => r.get(k)).filter((f) => f && f.reported).map((f) => f.bytes);
    return [k, seen.length ? median(seen) : null];
  }));
}

const kb = (n) => Math.round(n / 1024);

/** Every file one side loaded whose size was reported: the page weight, for a live site that shares few files with the preview. */
export const totalKb = (side) => kb([...side.values()].reduce((n, v) => n + (v || 0), 0));

export function compareKb(live, prev) {
  let l = 0, p = 0, unreported = 0;
  const only = (a, b) => {
    const ks = [...a.keys()].filter((k) => !b.has(k));
    unreported += ks.filter((k) => a.get(k) === null).length;
    const sized = ks.filter((k) => a.get(k) !== null);
    return { files: sized.length, kb: kb(sized.reduce((n, k) => n + a.get(k), 0)) };
  };
  for (const [k, v] of live) {
    if (!prev.has(k)) continue;
    const w = prev.get(k);
    if (v === null || w === null) { unreported++; continue; }
    l += v; p += w;
  }
  const onlyPrev = only(prev, live), onlyLive = only(live, prev);
  return { live: kb(l), prev: kb(p), unreported, onlyPrev, onlyLive };
}

export function kbNote(c) {
  const files = (n) => `${n} file${n === 1 ? "" : "s"}`;
  const lines = [`  KB: files both load, theme id ignored. Only the preview loads ${files(c.onlyPrev.files)} (${c.onlyPrev.kb} KB); only live loads ${files(c.onlyLive.files)} (${c.onlyLive.kb} KB).`];
  if (c.unreported) lines.push(`  ${files(c.unreported)} left out of KB: they read 0 bytes, as files preloaded by early hints (Link header) can on live.`);
  return lines;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function main() {
const PREVIEW_RAW = process.env.PREVIEW_URL || process.argv[2];
// Shopify's preview bar (about 370 KB, and it sometimes starts before the first paint) is never
// served to real visitors, so it is hidden with pb=0; the preview redirect still costs ~800 ms
// that a published theme will not (1 Oct 2026).
const PREVIEW = PREVIEW_RAW && !/[?&]pb=0/.test(PREVIEW_RAW) ? PREVIEW_RAW + (PREVIEW_RAW.includes("?") ? "&" : "?") + "pb=0" : PREVIEW_RAW;
const LIVE = process.env.LIVE_URL || process.argv[3];
if (!PREVIEW || !LIVE) {
  console.log("Nothing measured. Give it the preview and the live URL:");
  console.log("  PREVIEW_URL='https://<store>.myshopify.com/?preview_theme_id=<id>' LIVE_URL='https://<domain>/' npm run speed");
  process.exit(1);
}
// Devote's benchmark: mobile performance must sit above 80 (Marcel, 30 Sep 2026).
const MOBILE_FLOOR = 80;
// A store that has not launched (deploy.mjs sets PRELAUNCH and PREVIEW_COOKIE): LIVE is the
// client's old site, not a Shopify theme, so it is shown for comparison only. Being slower than
// the old site does not fail; the mobile benchmark still does. The cookie (storefront password)
// goes to the preview runs, and to live only when live is the same store (no custom domain yet).
const PRELAUNCH = process.env.PRELAUNCH === "1";
const COOKIE = process.env.PREVIEW_COOKIE || "";
// With no custom domain yet, live is the same store's published theme, not an old site: compared as live.
const OLD_SITE = PRELAUNCH && !liveCookie(LIVE, PREVIEW, "same-store");
const RUNS = Number(process.env.RUNS || 5); // five: on one machine a live site swung from 55 to 87 between runs
const dir = mkdtempSync(join(tmpdir(), "speed-walk-"));
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SEO = join(ROOT, "design", "seo-pages.json");
const PAGES = speedPages(existsSync(SEO) ? JSON.parse(readFileSync(SEO, "utf8")).pages || [] : [], process.env.SPEED_PAGES || "");

// The storefront password (before launch): Lighthouse's --extra-headers Cookie is lost on Shopify's
// preview redirect, which then sends the run to /password (one build measured an 82 KB password
// page as a score of 100). So the cookies go into a Chrome launched here, and Lighthouse runs in
// that Chrome without clearing its storage.
async function chromeWithCookies(url, cookie) {
  const { launch } = await import("chrome-launcher");
  const puppeteer = (await import("puppeteer-core")).default;
  const chrome = await launch({ chromeFlags: ["--headless=new"] });
  const b = await puppeteer.connect({ browserURL: `http://127.0.0.1:${chrome.port}` });
  const p = await b.newPage();
  const domain = new URL(url).hostname;
  await p.setCookie(...cookie.split(/;\s*/).filter((kv) => kv.includes("=")).map((kv) => { const k = kv.indexOf("="); return { name: kv.slice(0, k), value: kv.slice(k + 1), domain, path: "/", secure: true }; }));
  await p.close();
  b.disconnect();
  return chrome;
}

async function lighthouse(url, desktop, i, cookie) {
  const out = join(dir, `${desktop ? "d" : "m"}-${i}-${url.length}.json`);
  const chrome = cookie ? await chromeWithCookies(url, cookie) : null;
  const args = ["-y", "lighthouse@12", url, "--only-categories=performance", "--output=json",
    `--output-path=${out}`, "--quiet",
    desktop ? "--preset=desktop" : "--form-factor=mobile",
    ...(chrome ? [`--port=${chrome.port}`, "--disable-storage-reset"] : ["--chrome-flags=--headless=new"])];
  try {
    execCli("npx", args, { stdio: "ignore", timeout: 240000 });
  } catch {
    throw new Error(`Lighthouse did not finish for ${url}`);
  } finally {
    if (chrome) await chrome.kill();
  }
  const r = JSON.parse(readFileSync(out, "utf8"));
  if (!r.audits) throw new Error(`Lighthouse returned no audits for ${url}: ${JSON.stringify(r.runtimeError || r.error)}`);
  const finalUrl = r.finalDisplayedUrl || r.finalUrl;
  // A login-gated store sends guests to login with JavaScript after load, and Lighthouse scored the
  // login page under the page's name (7 Dec 2026); the password page did the same before launch.
  const elsewhere = landedElsewhere(url, finalUrl);
  if (elsewhere) throw new Error(`NOT CHECKED: ${url}: ${elsewhere}, so the score would be that page's`);
  return {
    score: Math.round(r.categories.performance.score * 100),
    lcp: r.audits["largest-contentful-paint"].numericValue / 1000,
    tbt: r.audits["total-blocking-time"].numericValue,
    cls: r.audits["cumulative-layout-shift"].numericValue,
    files: fileSizes(r),
    finalUrl,
  };
}

const at = (raw, path) => { const b = new URL(raw); const u = new URL(path, b.origin); for (const [k, v] of b.searchParams) if (!u.searchParams.has(k)) u.searchParams.set(k, v); return u.toString(); };
async function measure(url, desktop, cookie = "") {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await lighthouse(url, desktop, i, cookie));
  const pick = (k) => median(runs.map((r) => r[k]));
  return { score: pick("score"), lcp: pick("lcp"), tbt: pick("tbt"), cls: pick("cls"), files: sideSizes(runs.map((r) => r.files)), finalUrl: runs[0].finalUrl };
}

let worse = false, measured = 0;
const missed = [];
console.log(`Median of ${RUNS} Lighthouse runs each, on ${PAGES.join(", ")}\n`);
for (const path of PAGES) {
console.log(`${path}\nform     page     score   LCP s   TBT ms   CLS     KB`);
const LIVE_P = at(LIVE, path), PREVIEW_P = at(PREVIEW, path);
for (const desktop of [false, true]) {
  const form = desktop ? "desktop" : "mobile ";
  let live, prev;
  try {
    live = await measure(LIVE_P, desktop, liveCookie(LIVE, PREVIEW, COOKIE));
  } catch (e) {
    console.log(String(e.message || e));
    // live sent to its login page: the store is open to logged-in customers only, so nothing on this page can be measured
    const miss = { path, reason: String(e.message || e) };
    if (!loginOnly([miss])) process.exit(1);
    missed.push(miss);
    break;
  }
  try {
    prev = await measure(PREVIEW_P, desktop, COOKIE);
  } catch (e) {
    console.log(String(e.message || e));
    process.exit(1);
  }
  // Before launch live is the old site: it shares few files with the preview, so KB is each side's whole page.
  const cmp = compareKb(live.files, prev.files);
  live.kb = OLD_SITE ? totalKb(live.files) : cmp.live;
  prev.kb = OLD_SITE ? totalKb(prev.files) : cmp.prev;
  for (const [name, r] of [[OLD_SITE ? "old site" : "live   ", live], ["preview", prev]]) {
    console.log(`${form}  ${name}  ${String(r.score).padStart(5)}  ${r.lcp.toFixed(1).padStart(6)}  ${String(Math.round(r.tbt)).padStart(7)}  ${r.cls.toFixed(3)}  ${String(r.kb).padStart(5)}`);
  }
  if (!OLD_SITE) for (const line of kbNote(cmp)) console.log(line);
  measured++;
  if (prev.score < live.score || prev.lcp > live.lcp) {
    if (OLD_SITE) console.log(`  slower than the old site on ${form.trim()} (not a fail before launch: the old site is not a Shopify theme)`);
    else {
      worse = true;
      console.log(`  WORSE: the preview is slower than live on ${form.trim()} (${path})`);
    }
  }
  if (!desktop && prev.score <= MOBILE_FLOOR) {
    worse = true;
    console.log(`  BELOW THE BENCHMARK: mobile scores ${prev.score} on ${path}, and it must be above ${MOBILE_FLOOR}`);
  }
}
console.log("");
}
console.log("\nThe preview bar is hidden (pb=0); the preview redirect (about 800 ms) still counts against the preview.");
if (OLD_SITE) console.log(`The store has not launched: "old site" is ${LIVE}, the client's current site, shown for comparison only.`);
if (missed.length) {
  if (worse || !loginOnly(missed, { checked: measured })) process.exit(1);
  console.log(loginOnlyLine("speed", missed));
  process.exit(LOGIN_ONLY_EXIT);
}
process.exit(worse ? 1 : 0);
}

if (isMain(import.meta.url)) main();
