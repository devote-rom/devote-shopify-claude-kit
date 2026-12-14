// Two people, one theme: what deploy pushes, takes in, or stops on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, isTempName } from "../scripts/theme-sync.mjs";

test("only you changed it: push", () => {
  assert.deepEqual(classify({ a: "1" }, { a: "1" }, { a: "2" }), { take: [], clash: [], unknown: [] });
});
test("only they changed it: take theirs, never push your old copy over it", () => {
  assert.deepEqual(classify({ a: "1" }, { a: "2" }, { a: "1" }).take, ["a"]);
});
test("they added a file you do not have: take it", () => {
  assert.deepEqual(classify({}, { a: "2" }, {}).take, ["a"]);
});
test("you both changed it: a clash to merge", () => {
  assert.deepEqual(classify({ a: "1" }, { a: "2" }, { a: "3" }).clash, ["a"]);
});
test("you both made the same change: nothing to do", () => {
  assert.deepEqual(classify({ a: "1" }, { a: "2" }, { a: "2" }), { take: [], clash: [], unknown: [] });
});
test("no record of the last sync: a difference cannot be judged", () => {
  assert.deepEqual(classify(null, { a: "2" }, { a: "3" }).unknown, ["a"]);
  assert.deepEqual(classify(null, { a: "2" }, { a: "2" }).unknown, []);
});
test("temp files someone's editor or theme dev left on the theme are never taken, clashed or judged", () => {
  const remote = { "assets/base.css.tmp.48213": "x", "assets/app.tmp.js": "x", "snippets/a.liquid~": "x", "snippets/.a.liquid.swp": "x", "assets/b.css": "y" };
  assert.deepEqual(classify({}, remote, {}).take, ["assets/b.css"]);
  assert.deepEqual(classify({ "assets/app.tmp.js": "0" }, remote, { "assets/app.tmp.js": "1" }).clash, []);
  assert.deepEqual(classify(null, remote, {}).unknown, ["assets/b.css"]);
  for (const f of Object.keys(remote).slice(0, 4)) assert.equal(isTempName(f), true, f);
  for (const f of ["assets/b.css", "assets/template.js", "snippets/temperature.liquid", "assets/tmp.svg", "sections/item-temp.liquid", "assets/banner.swf"]) assert.equal(isTempName(f), false, f);
});
