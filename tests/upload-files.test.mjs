// 17 Dec 2026: upload-files.py staged every file that was not a video as an IMAGE, so an .mp3 failed at
// stagedUploadsCreate with "(audio/mpeg) is not a recognized format", and a PDF would have too.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "upload-files.py");
const PY = ["python3", "python"].find((c) => spawnSync(c, ["--version"], { encoding: "utf8" }).status === 0);

function py(code) {
  const prelude = [
    "import importlib.util, json, sys",
    "sys.dont_write_bytecode = True",
    "spec = importlib.util.spec_from_file_location('upload_files', sys.argv[1])",
    "m = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(m)",
  ].join("\n");
  const r = spawnSync(PY, ["-c", `${prelude}\n${code}`, SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test("each file is staged and created as the Files type its MIME type belongs to", (t) => {
  if (!PY) return t.skip("no Python on this machine");
  const names = ["hero.jpg", "logo.png", "film.mp4", "drag-sound.mp3", "size-guide.pdf", "data.unknownext"];
  const got = py(`print(json.dumps({n: m.file_kind(n) for n in ${JSON.stringify(names)}}))`);
  assert.deepEqual(got["hero.jpg"], ["image/jpeg", "IMAGE"]);
  assert.deepEqual(got["logo.png"], ["image/png", "IMAGE"]);
  assert.deepEqual(got["film.mp4"], ["video/mp4", "VIDEO"]);
  assert.deepEqual(got["drag-sound.mp3"], ["audio/mpeg", "FILE"]);
  assert.deepEqual(got["size-guide.pdf"], ["application/pdf", "FILE"]);
  assert.deepEqual(got["data.unknownext"], ["application/octet-stream", "FILE"]);
});

test("a ready file's ref follows its type: shop_images, files/videos, or a generic file's url", (t) => {
  if (!PY) return t.skip("no Python on this machine");
  const got = py(`print(json.dumps([
    m.ready_ref("IMAGE", "hero.png", {"image": {"url": "https://cdn.shopify.com/s/files/1/0/files/hero.jpg?v=1"}}),
    m.ready_ref("VIDEO", "film.mp4", {"filename": "film.mp4"}),
    m.ready_ref("FILE", "drag-sound.mp3", {"url": "https://cdn.shopify.com/s/files/1/0/files/drag-sound.mp3?v=2"}),
    m.ready_ref("FILE", "size-guide.pdf", {})
  ]))`);
  assert.deepEqual(got, [
    "shopify://shop_images/hero.jpg",
    "shopify://files/videos/film.mp4",
    "https://cdn.shopify.com/s/files/1/0/files/drag-sound.mp3?v=2",
    null,
  ]);
});

test("a file Shopify names differently from the local file says so", (t) => {
  if (!PY) return t.skip("no Python on this machine");
  const got = py(`print(json.dumps([
    m.rename_note("hero.png", "shopify://shop_images/hero.jpg"),
    m.rename_note("hero.jpg", "shopify://shop_images/hero.jpg"),
    m.rename_note("drag-sound.mp3", "https://cdn.shopify.com/s/files/1/0/files/drag-sound.mp3?v=2")
  ]))`);
  assert.match(got[0], /hero\.jpg/);
  assert.match(got[0], /hero\.png/);
  assert.equal(got[1], null);
  assert.equal(got[2], null);
});

test("upload-files.py uses the mapped type for both stagedUploadsCreate and fileCreate", () => {
  const src = readFileSync(SCRIPT, "utf8");
  assert.doesNotMatch(src, /"VIDEO" if is_video else "IMAGE"/);
  assert.match(src, /"resource": resource/);
  assert.match(src, /"contentType": resource/);
});
