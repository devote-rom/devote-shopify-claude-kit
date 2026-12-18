// The deploy script must name the store, the preview theme and the real domain.
// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { deployTargetNote, missingDeployTarget } from "../scripts/qa/deploy-target.mjs";

const pkg = (deploy) => JSON.stringify({ scripts: { deploy } });

test("a complete deploy script passes", () => {
  assert.deepEqual(missingDeployTarget(pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 123 --domain www.something.com.au")), []);
});

test("each missing piece is named", () => {
  assert.equal(missingDeployTarget(pkg("node scripts/deploy.mjs")).length, 3);
  const noDomain = missingDeployTarget(pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 123"));
  assert.equal(noDomain.length, 1);
  assert.match(noDomain[0], /--domain/);
});

test("the template's FILL-IN values do not count as filled in", () => {
  const t = pkg("node scripts/deploy.mjs --store FILL-IN.myshopify.com --theme FILL-IN-PREVIEW-THEME-ID --domain FILL-IN-www.store-domain.com.au");
  assert.equal(missingDeployTarget(t).length, 3);
});

// A store not launched yet often has no custom domain at all: its own myshopify.com address is the
// only true --domain, and rejecting it failed npm run qa on every deploy (18 Dec 2026).
test("the store's own myshopify address passes while it has no custom domain, with a note to change it at launch", () => {
  const own = pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 1 --domain something.myshopify.com");
  assert.deepEqual(missingDeployTarget(own), []);
  assert.match(deployTargetNote(own), /no custom domain.*--domain.*launch/i);
  assert.deepEqual(missingDeployTarget(pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 1 --domain https://Something.myshopify.com/")), []);
});

test("another store's myshopify address is not this store's domain", () => {
  assert.match(missingDeployTarget(pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 1 --domain acme.myshopify.com"))[0], /--domain/);
});

test("an empty or placeholder domain still fails, myshopify or not", () => {
  for (const d of ["", "--domain your-store.myshopify.com", "--domain FILL-IN.myshopify.com", "--domain www.example.com.au", "--domain localhost"]) {
    const missing = missingDeployTarget(pkg(`node scripts/deploy.mjs --store something.myshopify.com --theme 1 ${d}`));
    assert.equal(missing.length, 1, d);
    assert.match(missing[0], /--domain/, d);
  }
});

test("a real domain needs no note", () => {
  assert.equal(deployTargetNote(pkg("node scripts/deploy.mjs --store something.myshopify.com --theme 123 --domain www.something.com.au")), "");
});

test("no package.json, or no deploy script, is all three missing", () => {
  assert.equal(missingDeployTarget(null).length, 3);
  assert.equal(missingDeployTarget("{}").length, 3);
});
