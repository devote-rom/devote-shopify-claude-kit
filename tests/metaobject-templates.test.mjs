// Metaobject templates (templates/metaobject/*.json) are editor-owned like the top-level templates:
// deploy brings the theme's edits into the repo instead of pushing over them, and release sends a
// new one to live and never touches one live already has.
//
// Exists because deploy and release listed only templates/ and templates/customers/, so the
// editor-file check skipped metaobject templates and release never sent a new one (Dec 2026, found
// by reading the code). Runs the real deploy.mjs and release.mjs against a fake Shopify CLI that
// matches globs the way the real one does (templates/*.json also covers one folder down).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const themeDir = () => (opt("--theme") === "1" ? process.env.FAKE_LIVE : process.env.FAKE_THEME);
if (a[0] === "theme" && a[1] === "list") { console.log(JSON.stringify([{ id: 1, role: "live" }])); process.exit(0); }
if (a[0] === "theme" && a[1] === "pull") {
  const re = values("--only").map(glob);
  const src = themeDir(), dest = opt("--path");
  for (const f of walk(src)) { const r = rel(src, f); if (re.some((x) => x.test(r))) { mkdirSync(dirname(join(dest, r)), { recursive: true }); cpSync(f, join(dest, r)); } }
  process.exit(0);
}
if (a[0] === "theme" && a[1] === "push") {
  const from = a.includes("--path") ? opt("--path") : process.cwd();
  const ignoreFile = join(from, ".shopifyignore");
  const fromFile = existsSync(ignoreFile) ? readFileSync(ignoreFile, "utf8").split(/\\r?\\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : [];
  const ignored = [...fromFile, ...values("--ignore")].map(glob);
  const sent = walk(from).map((f) => rel(from, f)).filter((r) => THEME_DIRS.test(r) && !ignored.some((x) => x.test(r)));
  for (const r of sent) { mkdirSync(dirname(join(themeDir(), r)), { recursive: true }); cpSync(join(from, r), join(themeDir(), r)); }
  appendFileSync(process.env.FAKE_LOG, JSON.stringify(sent) + "\\n");
  console.log(JSON.stringify({ theme: { errors: {} } }));
  process.exit(0);
}
console.error("fake shopify: not handled: " + a.join(" "));
process.exit(1);
`;

const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const BOOK = "templates/metaobject/book.json";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "metaobject-tpl-"));
  const repo = join(dir, "repo"), theme = join(dir, "theme"), live = join(dir, "live"), bin = join(dir, "bin"), log = join(dir, "pushes.log");
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const runJs = join(bin, "node_modules", "@shopify", "cli", "bin", "run.js");
  put(bin, { [join("node_modules", "@shopify", "cli", "bin", "run.js")]: FAKE_CLI });
  writeFileSync(join(bin, "shopify"), `#!/bin/sh\nexec "${process.execPath}" "${runJs}" "$@"\n`);
  chmodSync(join(bin, "shopify"), 0o755);
  writeFileSync(join(bin, "shopify.cmd"), `@"${process.execPath}" "%~dp0node_modules\\@shopify\\cli\\bin\\run.js" %*\r\n`);
  writeFileSync(log, "");
  const env = { ...process.env, FAKE_THEME: theme, FAKE_LIVE: live, FAKE_LOG: log, SKIP_QA: "1", PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  delete env.Path;
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  const node = (script, args) => spawnSync(process.execPath, [join(repo, "scripts", script), ...args], { cwd: repo, env, encoding: "utf8" });
  const stamp = () => {
    const hash = spawnSync(process.execPath, ["--input-type=module", "-e", `import { codeHash } from ${JSON.stringify(new URL("file://" + join(repo, "scripts", "review-stamp.mjs")).href)}; console.log(codeHash())`], { cwd: repo, env, encoding: "utf8" }).stdout.trim();
    writeFileSync(join(repo, ".review-stamp.json"), JSON.stringify({ hash, at: "t", code: "c.md", security: "s.md" }));
    return hash;
  };
  const pushed = () => readFileSync(log, "utf8").split("\n").filter(Boolean).flatMap((l) => JSON.parse(l));
  const read = (root, f) => readFileSync(join(root, f), "utf8");
  return { dir, repo, theme, live, env, node, stamp, pushed, read };
}

const EDITOR = { "templates/index.json": '{ "sections": {} }', [BOOK]: '{ "sections": { "a": {} } }', "config/settings_data.json": "{}" };

function deploySetup() {
  const s = setup();
  put(s.theme, { "sections/a.liquid": "<p>old</p>", ...EDITOR });
  put(s.repo, { "sections/a.liquid": "<p>old</p>", ...EDITOR });
  const synced = s.node("deploy.mjs", ["--store", "acme.myshopify.com", "--theme", "2", "--pull"]);
  assert.equal(synced.status, 0, synced.stdout + synced.stderr);
  const deploy = (...extra) => s.node("deploy.mjs", ["--store", "acme.myshopify.com", "--theme", "2", "--skip-walks", ...extra]);
  return { ...s, deploy };
}

test("deploy brings a metaobject template edited on the theme into the repo and does not push over it", () => {
  const s = deploySetup();
  try {
    const theirs = '{ "sections": { "a": {}, "edited": {} } }';
    put(s.theme, { [BOOK]: theirs });
    put(s.repo, { "sections/a.liquid": "<p>new</p>" });
    s.stamp();
    const r = s.deploy("--with-json");
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /edited in the editor[\s\S]*templates\/metaobject\/book\.json/);
    assert.equal(s.read(s.repo, BOOK), theirs);
    assert.equal(s.read(s.theme, BOOK), theirs);
    assert.deepEqual(s.pushed(), []);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test("deploy sends a changed metaobject template only with --with-json, like a top-level template", () => {
  const s = deploySetup();
  try {
    const mine = '{ "sections": { "a": {}, "mine": {} } }';
    put(s.repo, { [BOOK]: mine });
    s.stamp();
    const plain = s.deploy();
    assert.equal(plain.status, 0, plain.stdout + plain.stderr);
    assert.ok(!s.pushed().includes(BOOK), plain.stdout);
    assert.notEqual(s.read(s.theme, BOOK), mine);
    const withJson = s.deploy("--with-json");
    assert.equal(withJson.status, 0, withJson.stdout + withJson.stderr);
    assert.ok(s.pushed().includes(BOOK), withJson.stdout);
    assert.equal(s.read(s.theme, BOOK), mine);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test("release sends a metaobject template live lacks and leaves the one live has", () => {
  const s = setup();
  try {
    const livesBook = '{ "sections": { "live": {} } }';
    put(s.live, { "sections/a.liquid": "<p>old</p>", "templates/index.json": "{}", [BOOK]: livesBook });
    put(s.repo, {
      "sections/a.liquid": "<p>old</p>",
      "templates/index.json": "{}",
      [BOOK]: '{ "sections": { "repo": {} } }',
      "templates/metaobject/author.json": '{ "sections": { "new": {} } }',
      "package.json": JSON.stringify({ scripts: { deploy: "node scripts/deploy.mjs --store acme.myshopify.com --theme 2 --domain www.acme.com.au" } }),
    });
    const git = (...a) => execFileSync("git", a, { cwd: s.repo, stdio: "pipe", env: s.env });
    git("init", "-q"); git("add", "-A"); git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "live as pulled");
    put(s.repo, { "sections/a.liquid": "<p>new</p>" });
    const hash = s.stamp();
    put(s.repo, {
      ".qa-pass.json": JSON.stringify({ codeHash: hash, store: "acme.myshopify.com", theme: "2" }),
      ".release-approval.json": JSON.stringify({ by: "A person", at: "t", store: "acme.myshopify.com", codeHash: hash }),
    });
    const r = s.node("release.mjs", []);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(s.pushed().includes("templates/metaobject/author.json"), r.stdout);
    assert.ok(existsSync(join(s.live, "templates/metaobject/author.json")), r.stdout);
    assert.ok(!s.pushed().includes(BOOK), r.stdout);
    assert.equal(s.read(s.live, BOOK), livesBook);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});
