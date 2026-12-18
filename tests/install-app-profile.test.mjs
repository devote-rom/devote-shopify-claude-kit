// install.sh in a Shopify app (shopify.app.toml, no layout/) installs the app profile: the ship gate,
// npm run qa and the review scripts, without the theme deploy target, the walks and their browsers
// or the theme's page list. A theme repo gets everything, as before.
//
// Exists because on a new app repo (15 Dec 2026) setup added the theme deploy script and asked for a
// preview theme id and a live domain the app does not have, and npm run qa failed on theme guards
// reading folders an app has not got, so every push was blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "install.sh"));
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const EXAMPLE = JSON.parse(readFileSync(join(KIT, "package.json.example"), "utf8")).scripts;
const put = (f, body) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };

// A repo holding files, installed into twice. npm, npx and claude are stubs that log their arguments.
function installed(files) {
  const dir = mkdtempSync(join(tmpdir(), "install-profile-"));
  const repo = join(dir, "repo"), bin = join(dir, "bin"), log = join(dir, "calls.log");
  for (const [f, body] of Object.entries(files)) put(join(repo, f), body);
  execFileSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
  for (const cli of ["npm", "npx", "claude"]) {
    put(join(bin, cli), `#!/bin/sh\necho "${cli} $*" >> "${log.replace(/\\/g, "/")}"\nexit 0\n`);
    chmodSync(join(bin, cli), 0o755);
  }
  const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin", ...(process.env.PATH || "").split(delimiter)].join(delimiter);
  let out = "";
  for (let i = 0; i < 2; i++) {
    const r = spawnSync("sh", [join(KIT, "install.sh")], { cwd: repo, env: { ...GIT_ENV, PATH }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    out += r.stdout;
  }
  const read = (f) => (existsSync(join(repo, f)) ? readFileSync(join(repo, f), "utf8") : null);
  return { dir, repo, out, read, calls: () => read(join("..", "calls.log")) || "" };
}

const APP = {
  "shopify.app.toml": 'client_id = "x"\nname = "locator"\n',
  "extensions/locator/blocks/locator.liquid": "<div>{{ block.settings.title }}</div>\n",
  "app/routes/index.ts": "export default function x() { return 1 }\n",
  "package.json": JSON.stringify({ name: "locator", private: true, scripts: { dev: "shopify app dev" } }, null, 2),
};

test("an app repo gets the app profile: gate, qa and reviews, no theme deploy, walks or page list", { skip: !inKit }, () => {
  const { dir, read, out, calls } = installed(APP);
  try {
    assert.match(out, /Shopify app/);
    const scripts = JSON.parse(read("package.json")).scripts;
    for (const k of ["qa", "qa:static", "test", "review:base", "review:stamp"]) assert.equal(scripts[k], EXAMPLE[k], k);
    for (const k of ["deploy", "approve", "release", "a11y", "speed", "carryover", "journeys", "live-sync", "dev:locales"]) assert.equal(scripts[k], undefined, k);
    assert.equal(scripts.dev, "shopify app dev", "the app's own scripts stay");
    assert.match(read(".shopifyignore") || "", /^config\/settings_data\.json$/m, "kept: the ship gate's tests read it until the quoted-push bug is fixed");
    assert.equal(read("design/seo-pages.json"), null);
    assert.doesNotMatch(calls(), /puppeteer|playwright/);
    assert.match(read(".claude/settings.json"), /ship-gate\.mjs/);
    assert.ok(read("scripts/qa/ship-gate.mjs") && read("scripts/review-stamp.mjs"));
    assert.ok(read(".devote-kit-version")?.trim());
    assert.doesNotMatch(out, /deploy script needs --store/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an app repo set up before the app profile loses the theme scripts the kit added, and keeps any a person changed", { skip: !inKit }, () => {
  const before = { ...EXAMPLE, speed: "node scripts/qa/speed-walk.mjs --mine", dev: "shopify app dev" };
  const { dir, read } = installed({ ...APP, "package.json": JSON.stringify({ name: "locator", scripts: before }, null, 2) });
  try {
    const scripts = JSON.parse(read("package.json")).scripts;
    assert.equal(scripts.deploy, undefined);
    assert.equal(scripts.approve, undefined);
    assert.equal(scripts.speed, "node scripts/qa/speed-walk.mjs --mine");
    assert.equal(scripts.qa, EXAMPLE.qa);
    assert.equal(scripts.dev, "shopify app dev");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a theme repo still gets the theme profile, even with a shopify.app.toml beside it", { skip: !inKit }, () => {
  for (const extra of [{}, { "shopify.app.toml": 'name = "x"\n' }]) {
    const { dir, read, out, calls } = installed({ "layout/theme.liquid": "{{ content_for_layout }}\n", "sections/main.liquid": "<p>x</p>\n", ...extra });
    try {
      assert.doesNotMatch(out, /app profile/i);
      const scripts = JSON.parse(read("package.json")).scripts;
      for (const k of Object.keys(EXAMPLE)) assert.equal(scripts[k], EXAMPLE[k], k);
      assert.match(read(".shopifyignore"), /^config\/settings_data\.json$/m);
      assert.ok(read("design/seo-pages.json"));
      assert.match(calls(), /npm install --save-dev .*puppeteer-core/);
      assert.match(out, /deploy script needs --store, --theme and --domain/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
