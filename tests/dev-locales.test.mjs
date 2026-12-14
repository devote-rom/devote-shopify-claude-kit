// npm run dev:locales sends locales/*.json to a development theme, and to nothing else.
//
// Exists because shopify theme dev never uploads locales (.shopifyignore lists them), so a dev theme
// showed "Translation missing" for every key a build added, and there was no gated way to send them:
// --only "locales/*.json" sends nothing and a --path push is refused by the ship gate (1 Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { devLocales, devThemeVerdict, localeFiles } from "../scripts/dev-locales.mjs";
import { hashFile } from "../scripts/theme-sync.mjs";
import { pushesEditorFilesDirectly, startsThemeDev } from "../scripts/qa/ship-gate.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "install.sh")); // this file is also copied into brand repos
const STORE = "acme.myshopify.com";
const THEMES = JSON.stringify([
  { id: 1, name: "Live", role: "live" },
  { id: 2, name: "ST 1.2", role: "unpublished" },
  { id: 3, name: "Development (abc-laptop)", role: "development" },
]);

function repo() {
  const root = mkdtempSync(join(tmpdir(), "dev-locales-"));
  const put = (f, s = "{}") => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), s); };
  put("package.json", JSON.stringify({ scripts: { deploy: `node scripts/deploy.mjs --store ${STORE} --theme 2 --domain www.acme.com.au` } }));
  for (const f of ["templates/index.json", "sections/header-group.json", "config/settings_data.json", "snippets/a.liquid", "locales/sub/x.json"]) put(f);
  put("locales/en.default.json", '{"cart":{"title":"Cart"}}');
  put("locales/en.default.schema.json");
  put("locales/fr.json");
  return root;
}

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

/** A fake Shopify CLI: answers theme list, records what each push's folder held at push time. */
function fakeCli({ list = THEMES, listFails = false, push = JSON.stringify({ theme: { errors: {} } }) } = {}) {
  const calls = [];
  const exec = (cmd, args) => {
    assert.equal(cmd, "shopify");
    const call = { args, sent: null };
    calls.push(call);
    if (args[0] === "theme" && args[1] === "list") {
      if (listFails) throw new Error("Command failed: shopify theme list\nNot logged in");
      return list;
    }
    if (args[0] === "theme" && args[1] === "push") {
      const dir = args[args.indexOf("--path") + 1];
      call.sent = walk(dir).map((f) => relative(dir, f).replace(/\\/g, "/")).sort();
      return push;
    }
    throw new Error(`unexpected shopify ${args.join(" ")}`);
  };
  return { exec, calls };
}

function run(argv, opts) {
  const lines = [];
  const code = devLocales({ argv: ["node", "dev-locales.mjs", ...argv], root: opts.root, exec: opts.exec, log: (s) => lines.push(s) });
  return { code, out: lines.join("\n") };
}

test("dev:locales pushes every locales/*.json, and nothing else, to a development theme", () => {
  const root = repo();
  const cli = fakeCli();
  const r = run(["--theme", "3"], { root, exec: cli.exec });
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(cli.calls[0].args, ["theme", "list", "--store", STORE, "--json"]);
  const push = cli.calls.find((c) => c.args[1] === "push");
  assert.ok(push, "pushed");
  assert.deepEqual(push.sent, ["locales/en.default.json", "locales/en.default.schema.json", "locales/fr.json"]);
  for (const f of ["--store", STORE, "--theme", "3", "--nodelete", "--json"]) assert.ok(push.args.includes(f), `${f} in ${push.args.join(" ")}`);
  for (const f of ["--live", "--allow-live", "--publish", "-l", "-a", "-p"]) assert.ok(!push.args.includes(f), f);
  assert.equal(existsSync(push.args[push.args.indexOf("--path") + 1]), false, "the temp folder is removed");
  assert.match(r.out, /en\.default\.json/);
  assert.deepEqual(localeFiles(root), ["locales/en.default.json", "locales/en.default.schema.json", "locales/fr.json"]);
});

test("dev:locales refuses any theme that is not a development theme, and never pushes", () => {
  const root = repo();
  for (const [theme, why] of [["1", /live/], ["2", /unpublished/], ["99", /not on acme\.myshopify\.com|no theme 99/i]]) {
    const cli = fakeCli();
    const r = run(["--theme", theme], { root, exec: cli.exec });
    assert.equal(r.code, 1, `${theme}: ${r.out}`);
    assert.match(r.out, why, theme);
    assert.match(r.out, /Nothing was pushed/, theme);
    assert.equal(cli.calls.filter((c) => c.args[1] === "push").length, 0, theme);
  }
});

test("dev:locales refuses when Shopify cannot be asked or its answer cannot be read", () => {
  const root = repo();
  for (const [name, cli] of [
    ["the CLI fails", fakeCli({ listFails: true })],
    ["unreadable output", fakeCli({ list: "Not a theme list" })],
    ["a theme with no role", fakeCli({ list: JSON.stringify([{ id: 3, name: "x" }]) })],
  ]) {
    const r = run(["--theme", "3"], { root, exec: cli.exec });
    assert.equal(r.code, 1, `${name}: ${r.out}`);
    assert.match(r.out, /Nothing was pushed/, name);
    assert.equal(cli.calls.filter((c) => c.args[1] === "push").length, 0, name);
  }
  assert.equal(devThemeVerdict(THEMES, "3").ok, true);
  assert.equal(devThemeVerdict(JSON.stringify({ themes: [{ id: "3", role: "development" }] }), "3").ok, true, "CLI 5.x shape");
  assert.equal(devThemeVerdict(null, "3").ok, false);
});

test("dev:locales needs a theme id and a store, and says a rejected push failed", () => {
  const root = repo();
  const none = run([], { root, exec: fakeCli().exec });
  assert.equal(none.code, 1);
  assert.match(none.out, /--theme/);
  const bare = mkdtempSync(join(tmpdir(), "dev-locales-nostore-"));
  const noStore = run(["--theme", "3"], { root: bare, exec: fakeCli().exec });
  assert.equal(noStore.code, 1);
  assert.match(noStore.out, /store/i);
  const typed = fakeCli();
  const other = run(["--theme", "3", "--store", "example.myshopify.com"], { root, exec: typed.exec });
  assert.equal(other.code, 0, "a --store typed after the script's own wins");
  assert.equal(typed.calls[0].args[3], "example.myshopify.com");
  const rejected = run(["--theme", "3"], { root, exec: fakeCli({ push: JSON.stringify({ theme: { errors: { "locales/fr.json": ["Invalid JSON"] } } }) }).exec });
  assert.equal(rejected.code, 1);
  assert.match(rejected.out, /locales\/fr\.json: Invalid JSON/);
  const unreadable = run(["--theme", "3"], { root, exec: fakeCli({ push: "something odd" }).exec });
  assert.equal(unreadable.code, 1);
  const noLocales = mkdtempSync(join(tmpdir(), "dev-locales-none-"));
  writeFileSync(join(noLocales, "package.json"), readFileSync(join(root, "package.json")));
  const r = run(["--theme", "3"], { root: noLocales, exec: fakeCli().exec });
  assert.equal(r.code, 1);
  assert.match(r.out, /no locales/i);
});

test("dev:locales run directly exits 1 with a message, never a silent pass", () => {
  const r = spawnSync(process.execPath, [join(KIT, "scripts", "dev-locales.mjs")], { cwd: tmpdir(), encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /--theme/);
});

// package.json.example is the kit's; install.sh adds its scripts to the brand's package.json.
test("dev:locales is wired into package.json for every brand", { skip: !inKit }, () => {
  const scripts = JSON.parse(readFileSync(join(KIT, "package.json.example"), "utf8")).scripts;
  assert.equal(scripts["dev:locales"], "node scripts/dev-locales.mjs");
});

test("theme dev gets a note about locales; template, section and settings JSON still never go by --path or --only", () => {
  for (const cmd of ["shopify theme dev --store acme", "npx shopify theme dev --theme 3", "cd theme && shopify theme dev"]) assert.equal(startsThemeDev(cmd), true, cmd);
  for (const cmd of ["shopify theme push --unpublished", 'grep -n "shopify theme dev" DEVOTE-KIT.md', "npm run dev:locales -- --theme 3"]) assert.equal(startsThemeDev(cmd), false, cmd);
  const gate = join(KIT, "scripts", "qa", "ship-gate.mjs");
  const hook = (command) => spawnSync(process.execPath, [gate], { input: JSON.stringify({ tool_input: { command } }), encoding: "utf8" });
  const dev = hook("shopify theme dev --store acme");
  assert.equal(dev.status, 0, dev.stderr);
  assert.doesNotMatch(dev.stdout, /"deny"/);
  assert.match(JSON.parse(dev.stdout).systemMessage, /npm run dev:locales -- --theme/);
  assert.equal(hook("shopify theme list --store acme").stdout, "", "no note for other theme commands");
  for (const cmd of [
    "shopify theme push --theme 3 --path /tmp/stage",
    "shopify theme push --theme 3 --only templates/index.json",
    "shopify theme push --theme 3 --only 'sections/*.json'",
    "shopify theme push --theme 3 --only config/settings_data.json",
  ]) assert.equal(pushesEditorFilesDirectly(cmd), true, cmd);
});

test("dev:locales refuses a --theme or --store given twice with different values, and never pushes", () => {
  const root = repo();
  for (const argv of [["--theme", "3", "--theme", "4"], ["--theme", "3", "--store", STORE, "--store", "example.myshopify.com"]]) {
    const cli = fakeCli();
    const r = run(argv, { root, exec: cli.exec });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /was given 2 times.*Nothing was pushed/);
    assert.equal(cli.calls.length, 0, "Shopify was not asked anything");
  }
  assert.equal(run(["--theme", "3", "--theme", "3"], { root, exec: fakeCli().exec }).code, 0, "the same value twice is one value");
});

// Without a record, the next deploy to the dev theme took the sent locales for editor changes and wrote
// them over locale edits made since (Dec 2026).
test("dev:locales records what it sent in that theme's editor baseline, and only there", () => {
  const root = repo();
  const file = join(root, ".editor-baseline.json");
  writeFileSync(file, JSON.stringify({ 2: { "locales/fr.json": "st-theme" }, 3: { "locales/fr.json": "old", "templates/index.json": "kept" } }));
  const r = run(["--theme", "3"], { root, exec: fakeCli().exec });
  assert.equal(r.code, 0, r.out);
  const after = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(after[2], { "locales/fr.json": "st-theme" }, "another theme's baseline is untouched");
  assert.equal(after[3]["templates/index.json"], "kept");
  for (const f of localeFiles(root)) assert.equal(after[3][f], hashFile(join(root, f), 16), f);
  // A rejected push records nothing, and a theme with no baseline does not get a partial one.
  writeFileSync(file, JSON.stringify({ 3: { "locales/fr.json": "old" } }));
  assert.equal(run(["--theme", "3"], { root, exec: fakeCli({ push: JSON.stringify({ theme: { errors: { "locales/fr.json": ["Invalid JSON"] } } }) }).exec }).code, 1);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { 3: { "locales/fr.json": "old" } });
  writeFileSync(file, JSON.stringify({ 2: { "locales/fr.json": "st-theme" } }));
  assert.equal(run(["--theme", "3"], { root, exec: fakeCli().exec }).code, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { 2: { "locales/fr.json": "st-theme" } });
});
