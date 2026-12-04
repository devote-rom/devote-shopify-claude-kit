// Every walk checks a phone at the height a real phone shows the page, never 844 or 900px.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PHONE, PHONES, heightFor } from "../scripts/qa/screens.mjs";
import { SIZES } from "../scripts/qa/widths-walk.mjs";

test("a phone width gets a real phone's page height", () => {
  assert.equal(heightFor(393), 659);
  assert.equal(heightFor(390), 664);
  assert.equal(heightFor(402), 681);
  assert.equal(heightFor(375), 553);
  // a width between phones takes the smaller phone's height, never a desktop one
  assert.equal(heightFor(400), 659);
  assert.ok(heightFor(1440) === 900);
});

test("no phone in the widths walk is checked 844 or 900px tall", () => {
  for (const [w, h] of SIZES.filter(([w]) => w <= 440)) assert.ok(h < 844, `${w}x${h}`);
  for (const p of PHONES) assert.ok(SIZES.some(([w, h]) => w === p.width && h === p.height), p.name);
  assert.ok(PHONE.height < 700);
});

test("no walk sets a phone width at 844 or 900px tall", () => {
  const dir = join(import.meta.dirname, "..", "scripts", "qa");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
    const src = readFileSync(join(dir, f), "utf8");
    assert.doesNotMatch(src, /width:\s*(3[2-9]\d|4[0-4]\d),\s*height:\s*(844|900)\b/, f);
    assert.doesNotMatch(src, /\[\s*"phone",\s*\d+,\s*(844|900)\s*\]/, f);
  }
});
