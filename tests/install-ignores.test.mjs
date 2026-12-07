// install.sh adds every ignore line it needs, each on its own, whatever the repo already lists.
//
// Exists because on one brand repo (27 Nov 2026) .gitignore already had node_modules/, and the
// installer added /parity/ and .deploy.lock/ only when node_modules/ was missing: the walks then
// left 91 MB of screenshots in parity/ showing as untracked. .shopifyignore had the same shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "install.sh")); // this file is also copied into brand repos
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

function install(repo, bin) {
  const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin", ...(process.env.PATH || "").split(delimiter)].join(delimiter);
  const r = spawnSync("sh", [join(KIT, "install.sh")], { cwd: repo, env: { ...GIT_ENV, PATH }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

test("ignore lines are added one by one, never skipped because one of them is already there", { skip: !inKit }, () => {
  const dir = mkdtempSync(join(tmpdir(), "install-ignores-"));
  const repo = join(dir, "repo"), bin = join(dir, "bin");
  try {
    const put = (f, body) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); };
    put(join(repo, "sections", "main.liquid"), "<p>x</p>\n");
    // Saved on Windows, with CRLF line ends: grep on macOS read "/parity/\r" as another line and
    // added /parity/ again on every install.
    put(join(repo, ".gitignore"), "node_modules/\r\n/parity/\r\n");
    put(join(repo, ".shopifyignore"), "design/\n");
    execFileSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
    // No network: npm, npx and claude are stubs that do nothing.
    for (const cli of ["npm", "npx", "claude"]) {
      put(join(bin, cli), "#!/bin/sh\nexit 0\n");
      chmodSync(join(bin, cli), 0o755);
    }
    install(repo, bin);
    install(repo, bin);

    const lines = (f) => readFileSync(join(repo, f), "utf8").split(/\r?\n/).filter(Boolean);
    const git = lines(".gitignore"), shop = lines(".shopifyignore");
    for (const l of ["node_modules/", "/parity/", ".deploy.lock/", "/design/visual-baseline/", ".theme-incoming/", ".release-approval.json", ".qa-pass.json", ".storefront-password"]) {
      assert.equal(git.filter((x) => x === l).length, 1, `.gitignore should list ${l} once:\n${git.join("\n")}`);
    }
    for (const l of ["config/settings_data.json", "templates/*.json", "templates/customers/*.json", "templates/metaobject/*.json", "sections/*.json", "locales/*.json", ".theme-incoming/", "node_modules/", "parity/", "design/", "scripts/"]) {
      assert.equal(shop.filter((x) => x === l).length, 1, `.shopifyignore should list ${l} once:\n${shop.join("\n")}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
