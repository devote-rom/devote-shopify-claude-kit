// npm run qa in a Shopify app (shopify.app.toml, no layout/): the kit's guards are theme guards and
// read sections/, templates/ and layout/, which an app has not got. Four of them crashed and one
// failed on "nothing checked", so qa could never pass and every push was blocked (15 Dec 2026). In an
// app they are listed as not run; the app's own guards still run and still fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isAppRepo, isThemeRepo } from "../scripts/qa/deploy-target.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function repoWith(files) {
  const repo = mkdtempSync(join(tmpdir(), "app-profile-"));
  const put = (f, body) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); };
  for (const [f, body] of Object.entries(files)) put(f, body);
  cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
  const kitFiles = [
    ...readdirSync(join(repo, "scripts")).filter((f) => f.endsWith(".mjs")).map((f) => `scripts/${f}`),
    ...readdirSync(join(repo, "scripts", "qa")).filter((f) => f.endsWith(".mjs")).map((f) => `scripts/qa/${f}`),
  ];
  put(".devote-kit-files", kitFiles.join("\n") + "\n");
  const git = (...a) => execFileSync("git", a, { cwd: repo, env: GIT_ENV, stdio: "pipe" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "start");
  const env = { ...GIT_ENV, PATH: dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]) };
  const qa = () => spawnSync(process.execPath, [join(repo, "scripts", "qa", "run-all.mjs")], { cwd: repo, env, encoding: "utf8" });
  return { repo, put, qa };
}

const APP = { "shopify.app.toml": 'name = "locator"\n', "extensions/locator/blocks/locator.liquid": "<div>{{ block.settings.title }}</div>\n", "app/routes/index.ts": "export default 1\n" };

test("isAppRepo: shopify.app.toml and no layout/; a theme is never an app", () => {
  const app = mkdtempSync(join(tmpdir(), "app-kind-"));
  try {
    writeFileSync(join(app, "shopify.app.toml"), "");
    assert.equal(isAppRepo(app), true);
    assert.equal(isThemeRepo(app), false);
    mkdirSync(join(app, "layout"));
    mkdirSync(join(app, "sections"));
    assert.equal(isAppRepo(app), false, "a theme with a stray shopify.app.toml is a theme");
    assert.equal(isThemeRepo(app), true);
  } finally { rmSync(app, { recursive: true, force: true }); }
});

test("qa in an app repo: the kit's theme guards are not run and say so, and qa passes", () => {
  const { repo, qa } = repoWith(APP);
  try {
    const r = qa();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /NOT CHECKED:[\s\S]*the kit's theme guards[\s\S]*Shopify app/);
    assert.doesNotMatch(r.stdout, /FAIL|ENOENT/);
    assert.doesNotMatch(r.stdout, /ok   (no-typed-prices|sized-images-shrink)\.mjs/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("qa in an app repo still runs the app's own guards, and fails on them", () => {
  const { repo, put, qa } = repoWith(APP);
  try {
    put("scripts/qa/app-webhook-verifies.mjs", 'import { existsSync } from "node:fs";\nif (existsSync(new URL("../../app/routes/webhook.ts", import.meta.url))) { console.log("app/routes/webhook.ts: body read before its HMAC"); process.exit(1); }\n');
    put("app/routes/webhook.ts", "export const action = async ({ request }) => request.json();\n");
    const r = qa();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /FAIL app-webhook-verifies\.mjs/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test("qa in a theme repo still runs every kit guard", () => {
  const { repo, put, qa } = repoWith({ "layout/theme.liquid": "{{ content_for_layout }}\n", "sections/main.liquid": "<p>{{ section.settings.x }}</p>\n", "templates/index.json": "{}\n" });
  try {
    put("sections/bad.liquid", "{% if product.title | upcase == 'X' %}x{% endif %}\n");
    const r = qa();
    assert.match(r.stdout, /FAIL liquid-no-filters-in-tags\.mjs/, r.stdout);
    assert.doesNotMatch(r.stdout, /the kit's theme guards/);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
