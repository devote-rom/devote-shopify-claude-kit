// Every walk does something when it is run. On Windows two walks told "run directly" by comparing
// import.meta.url with process.argv[1]; in a folder with a space they never started, printed nothing,
// exited 0, and deploy counted them as passed (Dec 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { kitOwns } from "../scripts/kit-files.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const owns = kitOwns(KIT);
// design-parity-walk has no "run directly" check: it always runs
const WALKS = readdirSync(join(KIT, "scripts", "qa")).filter((f) => (f.endsWith("-walk.mjs") || f === "find-state-pages.mjs") && f !== "design-parity-walk.mjs" && owns(`scripts/qa/${f}`));

test("a walk with no URL says so and exits 1, in a folder with a space", () => {
  const dir = mkdtempSync(join(tmpdir(), "walks run "));
  try {
    cpSync(join(KIT, "scripts"), join(dir, "scripts"), { recursive: true });
    const env = { ...process.env };
    for (const k of ["PREVIEW_URL", "LIVE_URL", "SHOP_DOMAIN", "THEME_ID", "SHOPIFY_STORE"]) delete env[k];
    assert.ok(WALKS.length >= 11, WALKS.join(", "));
    for (const w of WALKS) {
      const r = spawnSync(process.execPath, [join(dir, "scripts", "qa", w)], { cwd: dir, env, encoding: "utf8", timeout: 60000 });
      assert.equal(r.status, 1, `${w} exited ${r.status}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stdout.trim(), `${w} printed nothing`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
