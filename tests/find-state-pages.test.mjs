import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findStatePages } from "../scripts/qa/find-state-pages.mjs";
import { stateIncomplete } from "../scripts/qa/page-list.mjs";

// A refused catalogue read once wrote the 30-minute throttle mark, so every walk after it was
// skipped and the deploy failed while the store's pages loaded fine.
test("a refused catalogue is reported, the fixed pages still come back, and nothing is kept", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "cat-")), "catalogue.json");
  const { pages, problems } = await findStatePages("www.example.com", {
    store: "example.myshopify.com", file,
    run: () => { throw new Error("no store auth"); },
    fetchJson: async () => ({ miss: "the store answered HTTP 429" }),
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Admin API could not be read \(no store auth\).*429/);
  assert.ok(pages.some((p) => p.path === "/cart"));
  assert.equal(existsSync(file), false);
});

test("a state pages file from a refused look counts as incomplete", () => {
  const dir = mkdtempSync(join(tmpdir(), "state-"));
  const file = join(dir, "state-pages.json");
  assert.equal(stateIncomplete({ file }), false);
  writeFileSync(file, JSON.stringify({ incomplete: true, pages: [] }));
  assert.equal(stateIncomplete({ file }), true);
  writeFileSync(file, JSON.stringify({ pages: [] }));
  assert.equal(stateIncomplete({ file }), false);
});
