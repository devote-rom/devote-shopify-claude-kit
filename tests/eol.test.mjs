// A file that differs only in line endings (CRLF in the repo, LF on the theme) is not a change.
//
// Exists because on one build (Dec 2026) a PageFly stylesheet came into the repo from a Live Sync with
// CRLF line endings, the preview gave it back with LF after a push, and every deploy then copied the
// theme's LF copy into the repo and stopped with "Nothing was pushed", although git diff
// --ignore-cr-at-eol was empty. Restoring the file and deploying again looped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { classify, hashFile, upgradeBaseline } from "../scripts/theme-sync.mjs";
import { lineChanges } from "../scripts/small-change.mjs";
import { editorDiffers } from "../scripts/scoped-change.mjs";
import { approvalVerdict, inGitHistory } from "../scripts/approval.mjs";
import { qaPassVerdict } from "../scripts/qa-pass.mjs";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
// A git hook's GIT_DIR would point inGitHistory at the kit's own repo instead of the test's.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
for (const k of Object.keys(process.env)) if (k.startsWith("GIT_")) delete process.env[k];

const LF = "a {\n  color: red;\n}\n";
const CRLF = LF.replace(/\n/g, "\r\n");
// What a kit before this fix recorded: the hash of the raw bytes (20 characters for code, 16 for editor files).
const oldHash = (body, len = 20) => createHash("sha256").update(Buffer.from(body, "latin1")).digest("hex").slice(0, len);

function inDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "eol-"));
  const put = (f, body) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), Buffer.from(body, "latin1")); return join(dir, f); };
  try { return fn(dir, put); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a CRLF file and its LF copy hash the same; a real change still differs", () => inDir((dir, put) => {
  assert.equal(hashFile(put("repo/assets/x.css", CRLF)), hashFile(put("theme/assets/x.css", LF)));
  assert.notEqual(hashFile(put("repo/assets/y.css", CRLF.replace("red", "blue"))), hashFile(put("theme/assets/y.css", LF)));
  assert.equal(hashFile(put("lf.css", LF)), oldHash(LF), "an LF file hashes as before, so existing baselines keep matching");
  assert.equal(hashFile(put("lf.json", LF), 16), oldHash(LF, 16));
}));

test("binary files are hashed as they are", () => inDir((dir, put) => {
  const png = "\x89PNG\r\n\x1a\n" + "pixels\r\nmore";
  assert.notEqual(hashFile(put("a.png", png)), hashFile(put("b.png", png.replace(/\r\n/g, "\n"))));
  assert.equal(hashFile(put("c.png", png)), oldHash(png));
  const font = "wOF2\x00\x01\r\n";
  assert.notEqual(hashFile(put("a.woff2", font)), hashFile(put("b.woff2", font.replace(/\r\n/g, "\n"))));
  const nul = "data\x00\r\nmore";
  assert.notEqual(hashFile(put("a.bin.liquid", nul)), hashFile(put("b.bin.liquid", nul.replace(/\r\n/g, "\n"))), "a NUL byte marks a file as binary whatever its name");
}));

test("CRLF in the repo against LF on the theme is not someone else's change", () => inDir((dir, put) => {
  const local = { "assets/x.css": hashFile(put("repo/assets/x.css", CRLF)) };
  const remote = { "assets/x.css": hashFile(put("theme/assets/x.css", LF)) };
  // the baseline an older deploy left after pushing the CRLF file: the raw CRLF hash
  const base = upgradeBaseline({ "assets/x.css": oldHash(CRLF) }, [join(dir, "theme"), join(dir, "repo")]);
  assert.deepEqual(classify(base, remote, local), { take: [], clash: [], unknown: [] });
}));

test("an old raw-hash baseline still tells yours from theirs after the update", () => inDir((dir, put) => {
  const theme = join(dir, "theme"), repo = join(dir, "repo");
  // You edited a CRLF file; the theme still holds the LF copy of the last sync: yours to push, not a clash.
  put("theme/sections/a.liquid", LF); put("repo/sections/a.liquid", CRLF.replace("red", "blue"));
  // Someone else changed the theme; your CRLF copy is the last sync: theirs to take, not a clash.
  put("theme/sections/b.liquid", LF.replace("red", "green")); put("repo/sections/b.liquid", CRLF);
  // Both changed: still a clash.
  put("theme/sections/c.liquid", LF.replace("red", "green")); put("repo/sections/c.liquid", CRLF.replace("red", "blue"));
  const old = { "sections/a.liquid": oldHash(CRLF), "sections/b.liquid": oldHash(CRLF), "sections/c.liquid": oldHash(CRLF) };
  const map = (root) => Object.fromEntries(["a", "b", "c"].map((n) => [`sections/${n}.liquid`, hashFile(join(root, `sections/${n}.liquid`))]));
  const base = upgradeBaseline(old, [theme, repo]);
  assert.deepEqual(classify(base, map(theme), map(repo)), { take: ["sections/b.liquid"], clash: ["sections/c.liquid"], unknown: [] });
  assert.deepEqual(upgradeBaseline(null, [theme, repo]), null);
  const untouched = { "sections/z.liquid": "abc" };
  assert.deepEqual(upgradeBaseline(untouched, [theme, repo]), untouched, "an entry no file matches is kept as it is");
}));

test("an old editor baseline (16 characters) is read the same way", () => inDir((dir, put) => {
  put("theme/templates/index.json", '{\n"a": 1\n}\n'); put("repo/templates/index.json", '{\r\n"a": 1\r\n}\r\n');
  const base = upgradeBaseline({ "templates/index.json": oldHash('{\r\n"a": 1\r\n}\r\n', 16) }, [join(dir, "theme"), join(dir, "repo")], 16);
  assert.equal(base["templates/index.json"], hashFile(join(dir, "theme/templates/index.json"), 16));
}));

test("the fast lane counts only the lines that really changed", () => inDir((dir, put) => {
  const c = lineChanges(put("theme.liquid", "a\nb\nc\n"), put("repo.liquid", "a\r\nB\r\nc\r\n"));
  assert.deepEqual(c.added, ["B"]);
  assert.deepEqual(c.removed, ["b"]);
}));

test("the scoped lane does not call a CRLF copy of live's template a difference", () => inDir((dir, put) => {
  put("live/templates/product.json", '{\n"a": 1\n}\n'); put("repo/templates/product.json", '{\r\n"a": 1\r\n}\r\n');
  put("live/config/settings_data.json", '{"c": "red"}\n'); put("repo/config/settings_data.json", '{"c": "blue"}\r\n');
  assert.deepEqual(editorDiffers(join(dir, "live"), [join(dir, "repo")], ["templates/product.json", "config/settings_data.json"]), ["config/settings_data.json"]);
}));

test("release knows a live file whose only difference from a commit is its line endings", () => inDir((dir, put) => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, env: cleanEnv, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  put("repo/assets/x.css", CRLF);
  git("add", "."); git("commit", "-q", "-m", "x");
  assert.equal(inGitHistory(put("live/x.css", LF), { cwd: repo }), true);
  assert.equal(inGitHistory(put("live/y.css", LF.replace("red", "pink")), { cwd: repo }), false);
}));

// On one build (Dec 2026) a snippet committed with CRLF came back from the theme with LF. A missing
// final newline is the same kind of difference, and the review stamp hashed raw bytes, so after
// restoring the CRLF copy deploy said the code had changed since its review.
test("a missing final newline is not a change; an extra blank line still is", () => inDir((dir, put) => {
  assert.equal(hashFile(put("a.liquid", LF.slice(0, -1))), hashFile(put("b.liquid", CRLF)));
  assert.equal(hashFile(put("c.json", "{}"), 16), hashFile(put("d.json", "{}\n"), 16));
  assert.notEqual(hashFile(put("e.liquid", LF + "\n")), hashFile(put("f.liquid", LF)));
  assert.equal(hashFile(put("g.liquid", "")), oldHash(""), "an empty file is still empty");
}));

test("CRLF in the repo against LF with no final newline on the theme is not someone else's change", () => inDir((dir, put) => {
  const theme = join(dir, "theme"), repo = join(dir, "repo");
  const local = { "snippets/form.liquid": hashFile(put("repo/snippets/form.liquid", CRLF)) };
  const remote = { "snippets/form.liquid": hashFile(put("theme/snippets/form.liquid", LF.slice(0, -1))) };
  for (const old of [oldHash(CRLF), oldHash(LF.slice(0, -1))]) {
    assert.deepEqual(classify(upgradeBaseline({ "snippets/form.liquid": old }, [theme, repo]), remote, local), { take: [], clash: [], unknown: [] });
  }
}));

test("the fast lane does not count a missing final newline", () => inDir((dir, put) => {
  assert.deepEqual(lineChanges(put("theme.liquid", "a\nb"), put("repo.liquid", "a\r\nb\r\n")), { added: [], removed: [] });
}));

test("release knows a live file whose only difference from a commit is its final newline", () => inDir((dir, put) => {
  const repo = join(dir, "repo");
  mkdirSync(repo);
  const git = (...a) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: repo, env: cleanEnv, stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q");
  put("repo/snippets/form.liquid", CRLF.slice(0, -2));
  git("add", "."); git("commit", "-q", "-m", "x");
  assert.equal(inGitHistory(put("live/form.liquid", LF), { cwd: repo }), true);
}));

test("a review stamp still matches after the code flips between CRLF and LF", async () => {
  const repo = mkdtempSync(join(tmpdir(), "eol-stamp-"));
  try {
    cpSync(join(KIT, "scripts"), join(repo, "scripts"), { recursive: true });
    const put = (body) => { mkdirSync(join(repo, "snippets"), { recursive: true }); writeFileSync(join(repo, "snippets/form.liquid"), Buffer.from(body, "latin1")); };
    const { codeHash, codeHashes, reviewStatus, STAMP } = await import(pathToFileURL(join(repo, "scripts", "review-stamp.mjs")).href);
    const stamp = (hash) => writeFileSync(STAMP, JSON.stringify({ hash, at: "t", code: "c.md", security: "s.md" }));
    put(LF);
    stamp(codeHash());
    for (const body of [CRLF, LF.slice(0, -1), CRLF.slice(0, -2)]) { put(body); assert.equal(reviewStatus().ok, true, JSON.stringify(body)); }
    put(CRLF.replace("red", "blue"));
    assert.equal(reviewStatus().ok, false, "a real change still needs a review");
    // what a kit before this fix recorded in stamps, QA passes and approvals: the raw bytes of every code file
    put(CRLF);
    const old = createHash("sha256").update("snippets/form.liquid\0").update(Buffer.from(CRLF, "latin1")).update("\0").digest("hex").slice(0, 20);
    stamp(old);
    assert.equal(reviewStatus().ok, true, "a stamp an older kit wrote for these exact bytes still holds");
    const record = { by: "A person", store: "acme.myshopify.com", theme: "2", codeHash: old };
    assert.equal(qaPassVerdict(record, { codeHash: codeHashes(), store: "acme.myshopify.com", theme: "2" }).ok, true);
    assert.equal(approvalVerdict(record, { codeHash: codeHashes(), store: "acme.myshopify.com" }).ok, true);
    put(CRLF.replace("red", "blue"));
    assert.equal(qaPassVerdict(record, { codeHash: codeHashes(), store: "acme.myshopify.com", theme: "2" }).ok, false);
    assert.equal(approvalVerdict(record, { codeHash: codeHashes(), store: "acme.myshopify.com" }).ok, false);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
