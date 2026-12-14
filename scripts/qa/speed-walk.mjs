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
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { landedElsewhere } from "./preview-session.mjs";
import { LOGIN_ONLY_EXIT, loginOnly, loginOnlyLine } from "./login-only.mjs";
import { speedPages } from "./page-list.mjs";
import { execCli } from "../platform.mjs";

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
// goes to the preview runs only.
const PRELAUNCH = process.env.PRELAUNCH === "1";
const COOKIE = process.env.PREVIEW_COOKIE || "";
const RUNS = Number(process.env.RUNS || 5); // five: on one machine a live site swung from 55 to 87 between runs
const dir = mkdtempSync(join(tmpdir(), "speed-walk-"));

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
  const reqs = r.audits["network-requests"].details.items;
  return {
    score: Math.round(r.categories.performance.score * 100),
    lcp: r.audits["largest-contentful-paint"].numericValue / 1000,
    tbt: r.audits["total-blocking-time"].numericValue,
    cls: r.audits["cumulative-layout-shift"].numericValue,
    kb: Math.round(reqs.reduce((n, q) => n + (q.transferSize || 0), 0) / 1024),
    finalUrl,
  };
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SEO = join(ROOT, "design", "seo-pages.json");
const PAGES = speedPages(existsSync(SEO) ? JSON.parse(readFileSync(SEO, "utf8")).pages || [] : [], process.env.SPEED_PAGES || "");
const at = (raw, path) => { const b = new URL(raw); const u = new URL(path, b.origin); for (const [k, v] of b.searchParams) if (!u.searchParams.has(k)) u.searchParams.set(k, v); return u.toString(); };

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function measure(url, desktop, cookie = "") {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await lighthouse(url, desktop, i, cookie));
  const pick = (k) => median(runs.map((r) => r[k]));
  return { score: pick("score"), lcp: pick("lcp"), tbt: pick("tbt"), cls: pick("cls"), kb: pick("kb"), finalUrl: runs[0].finalUrl };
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
    live = await measure(LIVE_P, desktop);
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
  for (const [name, r] of [[PRELAUNCH ? "old site" : "live   ", live], ["preview", prev]]) {
    console.log(`${form}  ${name}  ${String(r.score).padStart(5)}  ${r.lcp.toFixed(1).padStart(6)}  ${String(Math.round(r.tbt)).padStart(7)}  ${r.cls.toFixed(3)}  ${String(r.kb).padStart(5)}`);
  }
  measured++;
  if (prev.score < live.score || prev.lcp > live.lcp) {
    if (PRELAUNCH) console.log(`  slower than the old site on ${form.trim()} (not a fail before launch: the old site is not a Shopify theme)`);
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
if (PRELAUNCH) console.log(`The store has not launched: "old site" is ${LIVE}, the client's current site, shown for comparison only.`);
if (missed.length) {
  if (worse || !loginOnly(missed, { checked: measured })) process.exit(1);
  console.log(loginOnlyLine("speed", missed));
  process.exit(LOGIN_ONLY_EXIT);
}
process.exit(worse ? 1 : 0);
