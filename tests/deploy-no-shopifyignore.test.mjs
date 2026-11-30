// The code push keeps editor files out by itself, with --ignore, so a repo with no .shopifyignore
// deploys instead of crashing, and one whose .shopifyignore lacks a glob still never sends it.
//
// Exists because one brand parks the kit's .shopifyignore outside the repo (it hides templates
// from Live Sync pulls and theme share), and deploy died with "ENOENT ... .shopifyignore" before
// pushing anything (Rom, 30 Nov 2026). Runs the real deploy.mjs against a fake Shopify CLI that
// honours --ignore and .shopifyignore the way the real one does (templates/*.json also covers one
// folder down, templates/customers/ and templates/metaobject/, because the CLI rewrites it to
// templates/**/*.json and matches with noglobstar), and logs every file each push sent
// (editor files match the theme, so the editor check passes and only the push decides what goes).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FAKE_CLI = `
const { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } = require("node:fs");
const { dirname, join, relative } = require("node:path");
const a = process.argv.slice(2);
const opt = (n) => a[a.indexOf(n) + 1];
const values = (n) => a.flatMap((x, i) => (x === n ? [a[i + 1]] : []));
const glob = (g) => {
  const body = g.replace(/[.]/g, "\\\\.").replace(/\\*/g, "[^/]*");
  const nested = /^templates\\/\\*(\\.(json|liquid))?$/.test(g);
  return new RegExp("^" + (nested ? body.replace("templates/", "templates/(?:[^/]+/)?") : body) + "$");
};
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const rel = (root, f) => relative(root, f).split("\\\\").join("/");
const THEME_DIRS = /^(assets|blocks|config|layout|locales|sections|snippets|templates)\\//;
if (a[0] === "theme" && a[1] === "list") { console.log(JSON.stringify([{ id: 1, role: "live" }])); process.exit(0); }
if (a[0] === "theme" && a[1] === "pull") {
  const re = values("--only").map(glob);
  const src = process.env.FAKE_THEME, dest = opt("--path");
  for (const f of walk(src)) { const r = rel(src, f); if (re.some((x) => x.test(r))) { mkdirSync(dirname(join(dest, r)), { recursive: true }); cpSync(f, join(dest, r)); } }
  process.exit(0);
}
if (a[0] === "theme" && a[1] === "push") {
  const from = a.includes("--path") ? opt("--path") : process.cwd();
  const ignoreFile = join(from, ".shopifyignore");
  const fromFile = existsSync(ignoreFile) ? readFileSync(ignoreFile, "utf8").split(/\\r?\\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  const ignored = [...fromFile, ...values("--ignore")].map(glob);
  const sent = walk(from).map((f) => rel(from, f)).filter((r) => THEME_DIRS.test(r) && !ignored.some((x) => x.test(r)));
  for (const r of sent) { mkdirSync(dirname(join(process.env.FAKE_THEME, r)), { recursive: true }); cpSync(join(from, r), join(process.env.FAKE_THEME, r)); }
  appendFileSync(process.env.FAKE_LOG, JSON.stringify(sent) + "\\n");
  console.log(JSON.stringify({ theme: { errors: {} } }));
  process.exit(0);
}
console.error("fake shopify: not handled: " + a.join(" "));
process.exit(1);
`;

const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };

const EDITOR = {
  "templates/index.json": '{ "sections": {} }',
  "templates/customers/account.json": '{ "sections": {} }',
  "templates/metaobject/book.json": '{ "sections": {} }',
  "config/settings_data.json": '{ "current": {} }',
  "sections/header-group.json": '{ "sections": {} }',
  "locales/en.default.json": '{ "general": {} }',
};

function setup(shopifyignore) {
  const dir = mkdtempSync(join(tmpdir(), "deploy-no-ignore-"));
  const repo = join(dir, "repo"), theme = join(dir, "theme"), bin = join(dir, "bin"), log = join(dir, "pushes.log");
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const runJs = join(bin, "node_modules", "@shopify", "cli", "bin", "run.js");
  put(bin, { [join("node_modules", "@shopify", "cli", "bin", "run.js")]: FAKE_CLI });
  writeFileSync(join(bin, "shopify"), `#!/bin/sh\nexec "${process.execPath}" "${runJs}" "$@"\n`);
  chmodSync(join(bin, "shopify"), 0o755);
  writeFileSync(join(bin, "shopify.cmd"), `@"${process.execPath}" "%~dp0node_modules\\@shopify\\cli\\bin\\run.js" %*\r\n`);
  writeFileSync(log, "");
  const env = { ...process.env, FAKE_THEME: theme, FAKE_LOG: log, SKIP_QA: "1", PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  delete env.Path;

  put(theme, { "sections/a.liquid": "<p>old</p>", ...EDITOR });
  put(repo, { "sections/a.liquid": "<p>new</p>", ...EDITOR });
  if (shopifyignore !== undefined) put(repo, { ".shopifyignore": shopifyignore });
  const stamp = spawnSync(process.execPath, ["--input-type=module", "-e", `import { codeHash } from ${JSON.stringify(new URL("file://" + join(repo, "scripts", "review-stamp.mjs")).href)}; console.log(codeHash())`], { cwd: repo, encoding: "utf8" });
  writeFileSync(join(repo, ".review-stamp.json"), JSON.stringify({ hash: stamp.stdout.trim(), at: "test", code: "c.md", security: "s.md" }));
  const deploy = () => spawnSync(process.execPath, [join(repo, "scripts", "deploy.mjs"), "--store", "acme.myshopify.com", "--theme", "2", "--first-sync", "--skip-walks"], { cwd: repo, env, encoding: "utf8" });
  const pushed = () => readFileSync(log, "utf8").split("\n").filter(Boolean).flatMap((l) => JSON.parse(l));
  return { dir, theme, deploy, pushed };
}

function assertCodeOnly({ dir, theme, deploy, pushed }) {
  try {
    const r = deploy();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /ENOENT/);
    assert.ok(pushed().includes("sections/a.liquid"), r.stdout);
    assert.match(readFileSync(join(theme, "sections/a.liquid"), "utf8"), /new/);
    for (const f of Object.keys(EDITOR)) {
      assert.ok(!pushed().includes(f), `${f} was pushed:\n${r.stdout}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a repo with no .shopifyignore deploys its code and never sends an editor file", () => {
  assertCodeOnly(setup());
});

test("a .shopifyignore that lists no editor files still never lets one through", () => {
  assertCodeOnly(setup("node_modules/\n"));
});

test("the kit's own .shopifyignore still deploys as before", () => {
  assertCodeOnly(setup("templates/*.json\nconfig/settings_data.json\nsections/*.json\nlocales/*.json\n"));
});
