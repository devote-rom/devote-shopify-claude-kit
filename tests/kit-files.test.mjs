// The kit's tests judge the kit's scripts, not scripts another tool put in scripts/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kitOwns } from "../scripts/kit-files.mjs";

test("with a list only the kit's files count; with none, or an empty one, every file does", () => {
  const root = mkdtempSync(join(tmpdir(), "kit-files-"));
  try {
    assert.equal(kitOwns(root)("scripts/anything.mjs"), true);
    writeFileSync(join(root, ".devote-kit-files"), "\n");
    assert.equal(kitOwns(root)("scripts/anything.mjs"), true);
    writeFileSync(join(root, ".devote-kit-files"), "scripts/deploy.mjs\r\nscripts/qa/ship-gate.mjs\r\n");
    assert.equal(kitOwns(root)("scripts/qa/ship-gate.mjs"), true);
    assert.equal(kitOwns(root)("scripts/brief-check.mjs"), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
