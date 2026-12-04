// npm run qa never calls the store: it runs on every push, so it needs no network (DEVOTE-KIT.md).
//
// Exists because run-all ran find-state-pages.mjs as if it were a guard (30 Nov 2026, one store):
// after a deploy's walks Shopify answered 429, the push gate's npm run qa failed on the catalogue
// read, and the push was blocked. Deploy finds the state pages itself (npm run pages) when the file
// is missing, incomplete or a month old.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GIT_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

test("npm run qa does not look for state pages on the store, and leaves design/state-pages.json alone", () => {
  const repo = mkdtempSync(join(tmpdir(), "qa-no-network-"));
  try {
    const put = (f, body) => { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), body); };
    put("sections/main.liquid", "<p>x</p>\n");
    // A domain that never answers, so any store call fails the way a 429 does.
    put("package.json", JSON.stringify({ scripts: { deploy: "node scripts/deploy.mjs --store acme.myshopify.com --theme 1 --domain acme.invalid" } }));
    const state = JSON.stringify({ found: "2026-11-01", pages: [{ path: "/products/sold-out", why: "sold out" }] }, null, 2) + "\n";
    put("design/state-pages.json", state);
    const git = (...a) => execFileSync("git", a, { cwd: repo, env: GIT_ENV, stdio: "pipe" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "theme as downloaded");
    cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true, filter: (src) => !src.endsWith("-baseline.json") });
    // No Shopify CLI on PATH, so theme check says NOT CHECKED instead of running for real.
    const env = { ...GIT_ENV, WALK_PACE_MS: "0", PATH: dirname(execFileSync(process.platform === "win32" ? "where" : "which", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]) };
    const out = spawnSync(process.execPath, [join(repo, "scripts", "qa", "run-all.mjs")], { cwd: repo, env, encoding: "utf8" }).stdout;
    assert.doesNotMatch(out, /find-state-pages|sold-out, sale and other product states/, out);
    // catalogue.mjs reads the store's products (setup and the walks run it), so it is not a guard either.
    assert.doesNotMatch(out, /catalogue\.mjs|Catalogue:/, out);
    assert.equal(readFileSync(join(repo, "design", "state-pages.json"), "utf8"), state);
    assert.equal(existsSync(join(repo, "parity", "catalogue.json")), false);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
