// `npm run deploy -- --theme X` puts a second --theme after the one package.json's script passes.
// 20 Nov 2026: scripts read the first copy, and a release meant for one theme went to another.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kitOwns } from "../scripts/kit-files.mjs";
import { spawnSync } from "node:child_process";
import { flag, flagList, flagValues, oneFlag, slashes } from "../scripts/platform.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the flag typed after npm run deploy -- wins over the script's own", () => {
  const argv = ["node", "deploy.mjs", "--store", "acme.myshopify.com", "--theme", "111", "--theme", "222"];
  assert.equal(flag("--theme", argv), "222");
  assert.equal(flag("--store", argv), "acme.myshopify.com");
  assert.deepEqual(flagValues("--theme", argv), ["111", "222"]);
  assert.equal(flag("--domain", argv), null);
  assert.equal(flag("--theme", ["node", "x", "--theme"]), null, "a flag with no value is no value");
});

test("no kit script reads the first copy of a flag", () => {
  const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith(".mjs") ? [join(d, f)] : []));
  const dirs = ["scripts", "hooks"].map((d) => join(KIT, d)).filter((d) => existsSync(d));
  const owns = kitOwns(KIT);
  const bad = dirs.flatMap(files)
    .filter((f) => owns(slashes(f.slice(KIT.length + 1))))
    .filter((f) => /process\.argv\.indexOf\(/.test(readFileSync(f, "utf8")));
  assert.deepEqual(bad.map((f) => f.slice(KIT.length + 1)), [], "use flag() from scripts/platform.mjs");
  // the same read on a copy of argv; deploy's pushChecked reads --path from the push it built itself
  const OWN_ARGS = { "scripts/deploy.mjs": ['args.indexOf("--path"'] };
  const copies = dirs.flatMap(files)
    .map((f) => [slashes(f.slice(KIT.length + 1)), readFileSync(f, "utf8")])
    .filter(([rel]) => owns(rel))
    .flatMap(([rel, src]) => [...src.matchAll(/\b(?:argv|args)\.(?:indexOf|lastIndexOf|find|findIndex)\(\s*["']--[\w-]+["']/g)]
      .map((m) => m[0]).filter((m) => !(OWN_ARGS[rel] || []).includes(m)).map((m) => `${rel}: ${m}`));
  assert.deepEqual(copies, [], "use flagList() or oneFlag() from scripts/platform.mjs");
});

// A flag that can name several things is collected; one that names one thing refuses a second value.
// 9 Dec 2026: `--json a --json b --json c` pushed only c, the deploy still said it was done, and the
// other two templates stayed old on the preview.
test("a list flag keeps every copy, and each copy may be comma separated", () => {
  const argv = (...a) => ["node", "deploy.mjs", ...a];
  assert.deepEqual(flagList("--json", argv("--json", "templates/a.json", "--json", "templates/b.json")), ["templates/a.json", "templates/b.json"], "repeated");
  assert.deepEqual(flagList("--json", argv("--json", "templates/a.json, templates/b.json")), ["templates/a.json", "templates/b.json"], "comma form");
  assert.deepEqual(flagList("--json", argv("--json", "templates/a.json,templates/b.json", "--with-json", "--json", "templates/c.json")), ["templates/a.json", "templates/b.json", "templates/c.json"], "mixed");
  assert.deepEqual(flagList("--json", argv("--json", "templates/a.json", "--json", "templates/a.json")), ["templates/a.json"], "a repeat of the same value is one value");
  assert.deepEqual(flagList("--json", argv("--with-json")), [], "absent is an empty list");
  assert.deepEqual(flagList("--json", argv("--json")), [], "a flag with no value is no value");
});

test("a one-value flag given two different values is refused, never quietly one of them", () => {
  const argv = (...a) => ["node", "x.mjs", ...a];
  assert.equal(oneFlag("--by", argv("--by", "Sam")), "Sam");
  assert.equal(oneFlag("--by", argv("--by", "Sam", "--by", "Sam")), "Sam", "the same value twice is one value");
  assert.equal(oneFlag("--by", argv()), null);
  assert.throws(() => oneFlag("--by", argv("--by", "Sam", "--by", "Alex")), /--by was given 2 times \(Sam, Alex\).*one value/);
});

test("a script refuses a repeated one-value flag with a clear message and changes nothing", () => {
  const r = spawnSync(process.execPath, [join(KIT, "scripts", "review-stamp.mjs"), "--code", "a.md", "--code", "b.md", "--security", "s.md"], { cwd: KIT, encoding: "utf8" });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /--code was given 2 times \(a\.md, b\.md\)/);
});

// Every flag() read is one of the deploy target flags package.json already passes, where the copy
// typed after `npm run deploy --` wins and deploy says so. Anything else is collected or refused.
test("no kit script keeps only the last copy of a flag without saying so", () => {
  const files = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : f.endsWith(".mjs") ? [join(d, f)] : []));
  const dirs = ["scripts", "hooks"].map((d) => join(KIT, d)).filter((d) => existsSync(d));
  const owns = kitOwns(KIT);
  // n: deploy's loop that says which copy of those three it used
  const LAST_WINS = { "scripts/deploy.mjs": ["--store", "--theme", "--domain", "n"] };
  const bad = dirs.flatMap(files)
    .map((f) => [slashes(f.slice(KIT.length + 1)), readFileSync(f, "utf8")])
    .filter(([rel]) => owns(rel) && rel !== "scripts/platform.mjs")
    .flatMap(([rel, src]) => [...src.matchAll(/(?<![\w.])flag\(\s*([^,)]*)/g)]
      .map((m) => m[1].trim())
      .filter((n) => !/^["'](?!--)/.test(n)) // a local flag("store") reading package.json's script, not the command line
      .filter((n) => !(LAST_WINS[rel] || []).includes(n.replace(/^["']|["']$/g, "")))
      .map((n) => `${rel}: ${n}`));
  assert.deepEqual(bad, [], "use flagList() for a flag that may name several things, oneFlag() for one that names one");
  const deploy = readFileSync(join(KIT, "scripts", "deploy.mjs"), "utf8");
  assert.match(deploy, /for \(const n of \["--store", "--theme", "--domain"\]\)/, "deploy says which copy of a target flag it used");
});

test("upload-files.py refuses a second --store before uploading anything", (t) => {
  const py = ["python3", "python"].find((c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0);
  if (!py) return t.skip("no Python on this machine");
  const r = spawnSync(py, [join(KIT, "scripts", "upload-files.py"), "--store", "acme.myshopify.com", "--store=example.myshopify.com", "nothing.jpg"], { encoding: "utf8" });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /--store was given 2 times.*Nothing was uploaded/);
});
