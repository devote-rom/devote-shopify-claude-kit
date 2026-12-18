// The plugin hook that keeps Shopify work inside a repo with the Devote kit. Run with: npm test
//
// The first cases are the gap it closes: a theme folder with no kit, where Claude edited and pushed
// with none of the checks (6 Nov 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "hooks", "kit-required.mjs")); // brand repos get tests/, not hooks/

// A pretend disk: a bare theme, a theme with the kit, an app, and a folder that is neither.
const DISK = new Set([
  "/work/bare/layout", "/work/bare/sections",
  "/work/brand/layout", "/work/brand/templates", "/work/brand/.devote-kit-version",
  "/work/app/shopify.app.toml",
  "/work/odd/shopify.app.toml", "/work/odd/layout",
  "/work/notes",
]);
// On Windows the hook resolves /work/bare to D:\work\bare, so the pretend disk is looked up without
// the drive and with forward slashes. Found on 24 Nov 2026 by the first Windows test run. The root
// is not a single letter: in Git Bash /w/bare is drive W, and the hook reads it that way.
const exists = (p) => DISK.has(String(p).replace(/^[A-Za-z]:/, "").replace(/\\/g, "/"));

test("editing a theme file in a folder without the kit is blocked, and says to run setup", { skip: !inKit }, async () => {
  const { editVerdict } = await import("../hooks/kit-required.mjs");
  assert.match(editVerdict("/work/bare/sections/main-product.liquid", { exists }), /\/devote-shopify:setup skill in (?:[A-Za-z]:)?[\\/]work[\\/]bare/);
  assert.match(editVerdict("/work/bare/snippets/deep/x.liquid", { exists }), /BLOCKED/);
  assert.match(editVerdict("/work/app/extensions/block/x.liquid", { exists }), /BLOCKED/);
});

test("the same edit in a kit repo, a non-theme file, or a folder that is not Shopify goes through", { skip: !inKit }, async () => {
  const { editVerdict } = await import("../hooks/kit-required.mjs");
  assert.equal(editVerdict("/work/brand/sections/main-product.liquid", { exists }), null);
  assert.equal(editVerdict("/work/bare/CLAUDE.md", { exists }), null, "setup writes CLAUDE.md and package.json");
  assert.equal(editVerdict("/work/bare/package.json", { exists }), null);
  assert.equal(editVerdict("/work/notes/todo.md", { exists }), null);
});

test("a theme push, share or publish from a folder without the kit is blocked", { skip: !inKit }, async () => {
  const { bashVerdict } = await import("../hooks/kit-required.mjs");
  for (const cmd of ["shopify theme push --unpublished", "shopify theme share", "npx shopify theme publish --theme 1", "shopify app deploy"])
    assert.match(bashVerdict(cmd, "/work/bare", { exists }) || "", /BLOCKED/, cmd);
  assert.match(bashVerdict("cd /work/bare && shopify theme push", "/work/notes", { exists }) || "", /no Devote kit/);
  assert.match(bashVerdict("shopify theme push --path /work/bare --unpublished", "/work/brand", { exists }) || "", /no Devote kit/);
  assert.match(bashVerdict("shopify theme push --path /tmp/x", "/work/brand", { exists }) || "", /not a Shopify theme or app folder/);
});

test("pushes from a kit repo, pulls and theme dev anywhere are left to the brand's own gate", { skip: !inKit }, async () => {
  const { bashVerdict } = await import("../hooks/kit-required.mjs");
  assert.equal(bashVerdict("shopify theme push --unpublished", "/work/brand", { exists }), null);
  assert.equal(bashVerdict("shopify theme pull --store x.myshopify.com", "/work/notes", { exists }), null);
  assert.equal(bashVerdict("shopify theme dev --store x.myshopify.com", "/work/bare", { exists }), null);
  assert.equal(bashVerdict("npm run deploy", "/work/brand", { exists }), null);
});

// 8 Dec 2026: on Windows, `cd "/d/Devote Digital/<brand>" && shopify theme share` was denied naming
// D:\d\Devote Digital\<brand>, a folder that does not exist. Git Bash's /d/ is drive D, and the hook
// read it as a folder called d on the session's drive, so a push from a kit repo was denied too.
const gitBash = (p) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

test("a Git Bash drive path (/d/...) in cd or --path is read as that drive on Windows", { skip: !inKit || process.platform !== "win32" }, async () => {
  const { bashVerdict, commandFolder } = await import("../hooks/kit-required.mjs");
  const brand = mkdtempSync(join(tmpdir(), "kit-required-brand-"));
  const bare = mkdtempSync(join(tmpdir(), "kit-required-bare-"));
  const notes = mkdtempSync(join(tmpdir(), "kit-required-notes-"));
  try {
    for (const dir of [brand, bare]) for (const sub of ["layout", "sections"]) mkdirSync(join(dir, sub));
    writeFileSync(join(brand, ".devote-kit-version"), "1\n");
    for (const form of [gitBash(brand), gitBash(brand).replace(/^\/([a-z])/, (_, d) => `/${d.toUpperCase()}`)]) {
      assert.equal(bashVerdict(`cd "${form}" && shopify theme push --unpublished`, notes), null, `cd ${form}`);
      assert.equal(bashVerdict(`shopify theme share --path "${form}"`, notes), null, `--path ${form}`);
    }
    const denied = bashVerdict(`cd "${gitBash(bare)}" && shopify theme share`, notes) || "";
    assert.match(denied, /has no Devote kit/);
    assert.ok(denied.toLowerCase().includes(bare.toLowerCase()), `names ${bare}: ${denied}`);
    assert.equal(commandFolder(`cd "/d/Devote Digital/x" && shopify theme push`, "C:\\w", "win32"), "D:\\Devote Digital\\x");
    assert.equal(commandFolder(`cd /c && shopify theme push`, "D:\\w", "win32"), "C:\\");
  } finally {
    for (const dir of [brand, bare, notes]) rmSync(dir, { recursive: true, force: true });
  }
});

test("off Windows, /d/... is an ordinary folder and stays as it is", { skip: !inKit }, async () => {
  const { commandFolder } = await import("../hooks/kit-required.mjs");
  for (const platform of ["darwin", "linux"]) {
    assert.match(commandFolder(`cd "/d/Devote Digital/x" && shopify theme push`, "/work/notes", platform), /^(?:[A-Za-z]:)?[\\/]d[\\/]Devote Digital[\\/]x$/);
    assert.match(commandFolder(`shopify theme push --path /d/x`, "/work/notes", platform), /^(?:[A-Za-z]:)?[\\/]d[\\/]x$/);
  }
});

test("changing theme files through the Admin API is blocked from anywhere", { skip: !inKit }, async () => {
  const { bashVerdict } = await import("../hooks/kit-required.mjs");
  const upsert = "shopify store execute --store x.myshopify.com --query 'mutation { themeFilesUpsert(themeId: \"gid://shopify/OnlineStoreTheme/1\", files: []) { job { id } } }'";
  assert.match(bashVerdict(upsert, "/work/brand", { exists }) || "", /Admin API/);
  assert.match(bashVerdict("curl -X PUT https://x.myshopify.com/admin/api/2025-01/themes/1/assets.json -d @a.json", "/work/brand", { exists }) || "", /Admin API/);
  assert.equal(bashVerdict("git commit -m 'Block themeFilesUpsert outside the kit'", "/work/brand", { exists }), null, "naming a mutation is not calling it");
  assert.equal(bashVerdict("curl https://x.myshopify.com/admin/api/2025-01/themes/1/assets.json", "/work/brand", { exists }), null, "reading is fine");
});

test("session start asks for the carry-over check once per brand, after everything else is in place", { skip: !inKit }, async () => {
  const { advice } = await import("../hooks/session-start.mjs");
  assert.match(advice({ isShopify: true, installed: "a", current: "a", noCarryover: true }), /npm run carryover/);
  assert.equal(advice({ isShopify: true, installed: "a", current: "a", noCarryover: false }), null);
  assert.match(advice({ isShopify: true, installed: "old", current: "a", noCarryover: true }), /out of date/, "update the kit first");
});

// Dec 2026: on Windows Claude Code runs commands through its PowerShell tool too, and the hook only
// read a command when the tool was Bash, so a push from a folder without the kit went through.
test("a store push sent through the PowerShell tool is read like one sent through Bash", { skip: !inKit }, async () => {
  const { spawnSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "kit-required-ps-"));
  try {
    for (const d of ["layout", "sections"]) mkdirSync(join(dir, d));
    const hook = (tool_name, command) => spawnSync(process.execPath, [join(KIT, "hooks", "kit-required.mjs")], { input: JSON.stringify({ tool_name, cwd: dir, tool_input: { command } }), encoding: "utf8" });
    for (const [tool, cmd] of [["Bash", "shopify theme push --unpublished"], ["PowerShell", "shopify theme push --unpublished"], ["PowerShell", "Shopify.cmd theme push --unpublished"], ["PowerShell", ".\\node_modules\\.bin\\shopify.cmd theme push --unpublished"]]) {
      const r = hook(tool, cmd);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /"deny"/, `${tool}: ${cmd}`);
    }
    const pull = hook("PowerShell", "shopify theme pull --store x");
    assert.doesNotMatch(pull.stdout, /"deny"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// A Shopify app without the kit is still blocked, but setup gives it the app profile: no theme
// deploy target to ask for (an app has no preview theme or live domain, 15 Dec 2026).
test("an app without the kit is told setup installs the app profile, not theme deploy checks", { skip: !inKit }, async () => {
  const { editVerdict, bashVerdict } = await import("../hooks/kit-required.mjs");
  for (const msg of [editVerdict("/work/app/extensions/block/x.liquid", { exists }), bashVerdict("shopify app deploy", "/work/app", { exists })]) {
    assert.match(msg || "", /BLOCKED/);
    assert.match(msg, /app profile/);
    assert.doesNotMatch(msg, /speed, SEO, accessibility/);
  }
  assert.doesNotMatch(bashVerdict("shopify app deploy", "/work/odd", { exists }) || "", /app profile/, "shopify.app.toml beside layout/ is a theme to install.sh, so no app profile");
  const theme = editVerdict("/work/bare/sections/main-product.liquid", { exists });
  assert.match(theme, /speed, SEO, accessibility/);
  assert.doesNotMatch(theme, /app profile/);
});
