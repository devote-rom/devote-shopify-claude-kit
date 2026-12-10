// npm run live-sync brings templates and settings in, which a pull into the repo leaves out.
// Runs the real script against a fake Shopify CLI, installed the way npm installs the real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { syncPlan } from "../scripts/live-sync.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE_CLI = `
const { cpSync } = require("node:fs");
const a = process.argv.slice(2);
if (a[0] === "theme" && a[1] === "pull" && a.includes("--live")) { cpSync(process.env.FAKE_THEME, a[a.indexOf("--path") + 1], { recursive: true }); process.exit(0); }
console.error("fake shopify: not handled: " + a.join(" "));
process.exit(1);
`;
const put = (root, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); } };
const GIT = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function setup(repoFiles, themeFiles) {
  const dir = mkdtempSync(join(tmpdir(), "live-sync-test-"));
  const repo = join(dir, "repo"), theme = join(dir, "theme"), bin = join(dir, "bin");
  put(theme, themeFiles);
  put(repo, repoFiles);
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true });
  const runJs = join(bin, "node_modules", "@shopify", "cli", "bin", "run.js");
  put(bin, { [join("node_modules", "@shopify", "cli", "bin", "run.js")]: FAKE_CLI });
  writeFileSync(join(bin, "shopify"), `#!/bin/sh\nexec "${process.execPath}" "${runJs}" "$@"\n`);
  chmodSync(join(bin, "shopify"), 0o755);
  writeFileSync(join(bin, "shopify.cmd"), `@"${process.execPath}" "%~dp0node_modules\\@shopify\\cli\\bin\\run.js" %*\r\n`);
  const env = { ...GIT, FAKE_THEME: theme, PATH: bin + delimiter + (process.env.PATH ?? process.env.Path ?? "") };
  delete env.Path;
  for (const a of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "start"]]) execFileSync("git", a, { cwd: repo, env });
  const sync = () => spawnSync(process.execPath, [join(repo, "scripts", "live-sync.mjs"), "--store", "acme.myshopify.com"], { cwd: repo, env, encoding: "utf8" });
  return { dir, repo, sync };
}
const REPO = { ".shopifyignore": "templates/*.json\nconfig/settings_data.json\n", "layout/theme.liquid": "old", "templates/index.json": '{"old":1}', "config/settings_data.json": '{"old":1}', "snippets/mine.liquid": "only in the repo" };
const LIVE = { "layout/theme.liquid": "new", "templates/index.json": '{"new":1}', "templates/customers/account.json": "{}", "config/settings_data.json": '{"new":1}' };

test("templates, settings and code come in from live, and nothing is deleted", () => {
  const { dir, repo, sync } = setup(REPO, LIVE);
  try {
    const r = sync();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const [f, body] of Object.entries(LIVE)) assert.equal(readFileSync(join(repo, f), "utf8"), body, f);
    assert.ok(existsSync(join(repo, "snippets/mine.liquid")));
    assert.match(r.stdout, /not on live[^]*snippets\/mine\.liquid/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("uncommitted theme work stops it, and a pull that is not a whole theme changes nothing", () => {
  const a = setup(REPO, LIVE);
  try {
    writeFileSync(join(a.repo, "templates/index.json"), '{"mine":1}');
    const r = a.sync();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(readFileSync(join(a.repo, "templates/index.json"), "utf8"), '{"mine":1}');
    assert.equal(readFileSync(join(a.repo, "layout/theme.liquid"), "utf8"), "old");
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
  const b = setup(REPO, { "templates/index.json": '{"new":1}' });
  try {
    const r = b.sync();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.equal(readFileSync(join(b.repo, "templates/index.json"), "utf8"), '{"old":1}');
  } finally { rmSync(b.dir, { recursive: true, force: true }); }
});

test("a file git ignores is never written over", () => {
  const { dir, repo, sync } = setup({ ...REPO, ".gitignore": "assets/local.css\n" }, { ...LIVE, "assets/local.css": "live" });
  try {
    put(repo, { "assets/local.css": "mine" });
    const r = sync();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(repo, "assets/local.css"), "utf8"), "mine");
    assert.match(r.stdout, /git ignores them[^]*assets\/local\.css/);
    assert.match(r.stdout, /Replaced by live's version[^]*templates\/index\.json/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the plan takes new and different files only", () => {
  assert.deepEqual(syncPlan(["a", "b", "c", "i"], ["a", "b", "i", "z"], (f) => f === "a", ["i"]), { added: ["c"], replaced: ["b"], left: ["i"], notOnLive: ["z"] });
});

test("a file that differs from live only in line endings or its final newline is not replaced", () => {
  const crlf = "{% form %}\r\n{% endform %}\r\n";
  const { dir, repo, sync } = setup({ ...REPO, "layout/theme.liquid": "new", "snippets/form.liquid": crlf }, { ...LIVE, "snippets/form.liquid": "{% form %}\n{% endform %}" });
  try {
    const r = sync();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(readFileSync(join(repo, "snippets/form.liquid"), "utf8"), crlf);
    assert.doesNotMatch(r.stdout, /snippets\/form\.liquid/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
