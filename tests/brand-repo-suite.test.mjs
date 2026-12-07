// The kit's tests pass in a brand repo, not only in the kit.
//
// Exists because 1.14.0 (8 Dec 2026) shipped a test that read package.json.example, a file only the
// kit has, so the suite failed in every brand repo on its first session after the update. The kit's
// own run passed, because every file is there. This installs the kit into an empty brand repo with
// install.sh itself and runs the copied tests there, so a test that needs a kit-only file has to
// skip outside the kit (see inKit in install-ignores.test.mjs) before it can be committed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "install.sh")); // this file is also copied into brand repos
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

test("every test the kit copies into a brand repo passes or skips there", { skip: !inKit || process.platform === "win32", timeout: 300_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "brand-suite-"));
  const repo = join(dir, "repo"), bin = join(dir, "bin");
  try {
    mkdirSync(join(repo, "sections"), { recursive: true });
    writeFileSync(join(repo, "sections", "main.liquid"), "<p>x</p>\n");
    execFileSync("git", ["init", "-q"], { cwd: repo, env: GIT_ENV });
    mkdirSync(bin);
    // No network: npm, npx and claude are stubs that do nothing.
    for (const cli of ["npm", "npx", "claude"]) { writeFileSync(join(bin, cli), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, cli), 0o755); }
    const PATH = [bin, dirname(process.execPath), "/usr/bin", "/bin", ...(process.env.PATH || "").split(delimiter)].join(delimiter);
    const inst = spawnSync("sh", [join(KIT, "install.sh")], { cwd: repo, env: { ...GIT_ENV, PATH }, encoding: "utf8" });
    assert.equal(inst.status, 0, inst.stdout + inst.stderr);
    // The stub npm installs nothing; lend the kit's own packages when it has them.
    if (existsSync(join(KIT, "node_modules")) && !existsSync(join(repo, "node_modules"))) symlinkSync(join(KIT, "node_modules"), join(repo, "node_modules"), "dir");

    const files = readdirSync(join(repo, "tests")).filter((f) => f.endsWith(".test.mjs")).map((f) => join("tests", f));
    assert.ok(files.length > 10, `install.sh copied only ${files.length} tests`);
    // NODE_TEST_CONTEXT would make the inner run report to this one instead of exiting with its result.
    const env = { ...GIT_ENV, PATH: process.env.PATH };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ["--test", ...files], { cwd: repo, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const failed = [...new Set((r.stdout + r.stderr).split("\n").filter((l) => /^\s*(✖|not ok)/.test(l)).map((l) => l.trim()))];
    assert.equal(r.status, 0, `tests that fail in a brand repo (a kit-only file needs { skip: !inKit }):\n${failed.join("\n")}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
