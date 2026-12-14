// The speed walk's KB column, without Lighthouse. On one store the live theme's preloaded files
// (sent in a Link header and fetched by Chrome as early hints) read 0 bytes in some Lighthouse runs,
// and the preview, which arrives through a redirect, read them in full: the preview looked about
// 350 KB heavier on every page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fileSizes, sideSizes, compareKb, kbNote, totalKb } from "../scripts/qa/speed-walk.mjs";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "speed");
const report = (name) => JSON.parse(readFileSync(join(FIX, name), "utf8"));
const side = (...reports) => sideSizes(reports.map(fileSizes));
const kb = (bytes) => Math.round(bytes / 1024);

test("preloaded files that read 0 bytes on live are left out of both sides, not counted as free", () => {
  const live = report("live.json"), prev = report("preview.json");
  const raw = (r) => kb(r.audits["network-requests"].details.items.reduce((n, q) => n + (q.transferSize || 0), 0));
  assert.ok(raw(prev) - raw(live) > 250, "the fixture reproduces the gap the raw sum showed");
  const c = compareKb(side(live), side(prev));
  assert.equal(c.unreported, 3);
  assert.equal(c.live, kb(100000 + 20000 + 40000));
  assert.equal(c.prev, kb(1000 + 101000 + 21000 + 40000)); // the preview's redirect counts with its page
  assert.ok(c.prev - c.live < 5);
});

test("files only one side loads are counted apart, with the theme id ignored", () => {
  const c = compareKb(side(report("live.json")), side(report("preview.json")));
  assert.deepEqual(c.onlyPrev, { files: 1, kb: kb(8000) });
  assert.deepEqual(c.onlyLive, { files: 0, kb: 0 });
});

test("a file that read 0 in one run takes its size from the runs that reported it", () => {
  const zero = report("live.json");
  const full = report("live.json");
  for (const q of full.audits["network-requests"].details.items) if (/\/assets\//.test(q.url) && !q.transferSize) q.transferSize = 50000;
  const c = compareKb(side(zero, full, full), side(report("preview.json")));
  assert.equal(c.unreported, 0);
  assert.equal(c.live, kb(100000 + 20000 + 40000 + 3 * 50000));
});

test("a data: URL is not a download and a beacon with no body is not a missing size", () => {
  const files = fileSizes(report("live.json"));
  assert.equal([...files.keys()].some((k) => k.startsWith("data:")), false);
  assert.equal(files.get("www.google.com/ccm/collect").reported, true);
});

test("a second request for a file served from cache does not hide the first one's size", () => {
  const r = report("preview.json");
  r.audits["network-requests"].details.items.push({ url: "https://shop.example/cdn/shop/files/hero.jpg?width=750", statusCode: 200, transferSize: 0, resourceSize: 40000 });
  const files = fileSizes(r);
  assert.deepEqual([files.get("/cdn/shop/files/hero.jpg").bytes, files.get("/cdn/shop/files/hero.jpg").reported], [40000, true]);
});

test("the page's own files match when the preview is on another host", () => {
  const prev = report("preview.json");
  const moved = JSON.parse(JSON.stringify(prev).replaceAll("https://shop.example/", "https://other-host.example/"));
  const c = compareKb(side(report("live.json")), side(moved));
  assert.equal(c.unreported, 3);
  assert.deepEqual(c.onlyPrev, { files: 1, kb: kb(8000) });
});

test("the note says what the KB column counts and why files were left out", () => {
  const note = kbNote(compareKb(side(report("live.json")), side(report("preview.json")))).join("\n");
  assert.match(note, /3 files/);
  assert.match(note, /0 bytes/);
  assert.match(note, /only the preview loads 1 file \(8 KB\)/i);
});

test("a file only one side loads, with no size reported, is left out rather than counted as 0 KB", () => {
  const live = report("live.json");
  live.audits["network-requests"].details.items.push({ url: "https://shop.example/cdn/shop/t/111/assets/old.js?v=1", statusCode: 200, transferSize: 0, resourceSize: 9000 });
  const c = compareKb(side(live), side(report("preview.json")));
  assert.deepEqual(c.onlyLive, { files: 0, kb: 0 });
  assert.equal(c.unreported, 4);
});

test("before launch each side's KB is its whole page, since the old site shares few files", () => {
  assert.equal(totalKb(side(report("preview.json"))), kb(1000 + 101000 + 58000 + 105000 + 99000 + 21000 + 40000 + 8000));
  assert.equal(totalKb(side(report("live.json"))), kb(100000 + 20000 + 40000));
});

test("only a theme's assets folder loses its id", () => {
  const r = report("live.json");
  r.audits["network-requests"].details.items.push({ url: "https://shop.example/pages/t/5/x", statusCode: 200, transferSize: 10, resourceSize: 10 });
  assert.ok(fileSizes(r).has("/pages/t/5/x"));
  assert.ok(fileSizes(r).has("/cdn/shop/t/_/assets/app.js"));
});
