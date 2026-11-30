// hooks/run.sh, which starts every plugin hook. Run with: npm test
//
// A teammate in T3 Code saw "A hook of the devote-shopify plugin gave no usable answer" twice on
// every command (30 Nov 2026): Claude ran without `node` on its PATH, so both Bash hooks ended with
// exit 127. Claude Code only takes exit 0 or 2 from a hook.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const inKit = existsSync(join(KIT, "hooks", "run.sh")); // brand repos get tests/, not hooks/
const NO_NODE_PATH = process.platform === "win32" ? process.env.PATH : "/usr/bin:/bin";

// A copy of run.sh next to pretend hooks, with HOME in a temp folder so the log lands there.
function sandbox(hooks = {}) {
  const root = mkdtempSync(join(tmpdir(), "devote-run-"));
  mkdirSync(join(root, "hooks"));
  copyFileSync(join(KIT, "hooks", "run.sh"), join(root, "hooks", "run.sh"));
  for (const [name, body] of Object.entries(hooks)) writeFileSync(join(root, "hooks", `${name}.mjs`), body);
  return root;
}
function run(root, hook, { node = process.execPath, input = "{}", project } = {}) {
  const env = { ...process.env, HOME: root, PATH: NO_NODE_PATH, DEVOTE_NODE_CANDIDATES: node };
  if (project) env.CLAUDE_PROJECT_DIR = project;
  return spawnSync("sh", [join(root, "hooks", "run.sh"), hook], { input, env, encoding: "utf8" });
}
const log = (root) => {
  const p = join(root, ".claude", "devote-shopify-hooks.log");
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

test("every plugin hook starts through run.sh, never bare node", { skip: !inKit }, () => {
  const hooks = JSON.parse(readFileSync(join(KIT, "hooks", "hooks.json"), "utf8")).hooks;
  const commands = Object.values(hooks).flat().flatMap((m) => m.hooks).map((h) => h.command);
  assert.ok(commands.length >= 4);
  for (const c of commands) assert.match(c, /^sh "\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/run\.sh" [a-z-]+$/, c);
  for (const c of commands) assert.ok(existsSync(join(KIT, "hooks", `${c.split(" ").pop()}.mjs`)), c);
});

test("finds node off PATH and passes a JSON answer through", { skip: !inKit }, () => {
  const root = sandbox({ answer: 'process.stdout.write(JSON.stringify({ ok: true }));' });
  const r = run(root, "answer");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true });
});

test("a block (exit 2) stays a block, with its reason", { skip: !inKit }, () => {
  const root = sandbox({ block: 'process.stderr.write("use the script"); process.exit(2);' });
  const r = run(root, "block");
  assert.equal(r.status, 2);
  assert.match(r.stderr, /use the script/);
});

test("a crash is logged and lets the action through instead of a warning", { skip: !inKit }, () => {
  const root = sandbox({ crash: 'import "./missing.mjs";' });
  const r = run(root, "crash");
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.match(log(root), /crash: exit 1 .*missing\.mjs/);
});

test("no node anywhere: silent, logged, and session start tells Claude in a Shopify folder", { skip: !inKit }, () => {
  const root = sandbox();
  const r = run(root, "kit-required", { node: "" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, "");
  assert.match(log(root), /kit-required: Node\.js not found/);

  const theme = join(root, "theme");
  mkdirSync(join(theme, "sections"), { recursive: true });
  mkdirSync(join(theme, "layout"));
  const s = run(root, "session-start", { node: "", project: theme });
  assert.equal(s.status, 0);
  assert.match(s.stdout, /Node\.js was not found/);
  assert.equal(run(root, "session-start", { node: "", project: root }).stdout, "");
});

test("the real kit-required hook still blocks a push from a folder without the kit", { skip: !inKit }, () => {
  const bare = mkdtempSync(join(tmpdir(), "devote-bare-"));
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command: "shopify theme push" }, cwd: bare });
  const r = spawnSync("sh", [join(KIT, "hooks", "run.sh"), "kit-required"], {
    input, encoding: "utf8", env: { ...process.env, PATH: NO_NODE_PATH, DEVOTE_NODE_CANDIDATES: process.execPath },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
});
