// Code files and other people: what deploy may push, what it must take in, and what clashes.
//
// Exists because two people building the same theme from different Macs overwrote each other's
// code. Deploy pushed the whole local copy, so the second deploy quietly put back the old version
// of every snippet the first person had changed (Marcel, 2 Oct 2026: "if multiple people are
// working on the same theme, can this gate mitigate overwriting each other's files?"). Editor JSON
// already had a baseline; code files now have one too, in .theme-baseline.json: the hash of every
// code file as the theme held it the last time this repo synced with it.
//
// For each file, with base = baseline, remote = the theme now, local = this repo:
//   remote == base or remote == local   -> nobody else changed it, or they made the same change: push
//   remote != base and local == base    -> someone else changed it and you did not: take theirs
//   remote != base and local != base    -> you both changed it: a clash, merge before deploying
// A file with no baseline (the first deploy from this repo) cannot be told apart, so a difference
// there is reported and needs --first-sync to push over it.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { slashes } from "./platform.mjs";

export const CODE_DIRS = ["sections", "snippets", "blocks", "layout", "assets"];
export const CODE_FILES = ["config/settings_schema.json"];
// Liquid templates (alternate views like cart.<app>.json.liquid, page.<x>.liquid) are code, not editor
// content: without this, release never pushed a new one, so a view an app fetches 404'd on live while
// it worked on the preview.
export const CODE_TEMPLATE_DIRS = ["templates", "templates/customers"];
export const CODE_GLOBS = [...CODE_DIRS.map((d) => `${d}/*`), ...CODE_TEMPLATE_DIRS.map((d) => `${d}/*.liquid`), ...CODE_FILES];

// Line endings are not a change. A Live Sync can bring a file in with CRLF, and the theme gives it
// back with LF once pushed; hashing raw bytes made every deploy take the theme's LF copy as someone
// else's edit and stop, in a loop (Dec 2026). Text files are hashed with CRLF read as LF and a missing
// final newline added. Binary files (a known image, font or media extension, or any NUL byte) are
// hashed as they are.
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|heic|woff2?|ttf|otf|eot|mp4|webm|mov|m4v|mkv|avi|mp3|m4a|aac|flac|wav|ogg|pdf|zip|gz|svgz|psd|wasm)$/i;
export const isText = (p, bytes) => !BINARY.test(p) && !bytes.includes(0);
const digest = (bytes, len) => createHash("sha256").update(bytes).digest("hex").slice(0, len);
const latin1 = (text) => Buffer.from(text, "latin1");

/**
 * The forms of a file's bytes: as stored (raw), as compared (lf: LF endings and a final newline), and
 * every form that reads as the same text (same: LF or CRLF, with or without the final newline). A
 * binary file has one form.
 */
export function eolForms(p) {
  const raw = readFileSync(p);
  if (!isText(p, raw)) return { raw, lf: raw, same: [raw] };
  const text = raw.toString("latin1").replace(/\r\n/g, "\n");
  const lf = text && !text.endsWith("\n") ? text + "\n" : text, open = lf.slice(0, -1);
  const texts = open && !open.endsWith("\n") ? [lf, open] : [lf];
  return { raw, lf: latin1(lf), get same() { return [raw, ...texts.flatMap((t) => [latin1(t), latin1(t.replace(/\n/g, "\r\n"))])]; } };
}

/** The file's hash as compared (eolForms lf). len: 20 for code baselines, 16 for editor baselines. */
export const hashFile = (p, len = 20) => digest(eolForms(p).lf, len);

/**
 * A baseline from an older kit holds hashes of raw bytes, or of LF text without the final newline
 * added, so such an entry would never equal the file's hash now and every such file would look
 * changed. An entry that is the hash of any same form of a copy in any of dirs records that content:
 * it becomes that copy's hash. Any other entry is kept as it is.
 */
export function upgradeBaseline(base, dirs, len = 20) {
  if (!base) return base;
  const out = { ...base };
  for (const [f, h] of Object.entries(base)) {
    for (const d of dirs) {
      const p = join(d, f);
      if (!existsSync(p) || !statSync(p).isFile()) continue;
      const forms = eolForms(p);
      const now = digest(forms.lf, len);
      if (h !== now && forms.same.some((b) => h === digest(b, len))) { out[f] = now; break; }
    }
  }
  return out;
}

// Code files under dir: everything in the code folders except the editor-owned section groups.
export function codeFilesIn(dir) {
  const out = [];
  for (const d of CODE_DIRS) {
    const full = join(dir, d);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full)) {
      const p = join(full, f);
      if (statSync(p).isFile() && !(d === "sections" && f.endsWith(".json"))) out.push(slashes(relative(dir, p)));
    }
  }
  for (const d of CODE_TEMPLATE_DIRS) {
    const full = join(dir, d);
    if (!existsSync(full)) continue;
    for (const f of readdirSync(full)) if (f.endsWith(".liquid") && statSync(join(full, f)).isFile()) out.push(slashes(relative(dir, join(full, f))));
  }
  for (const f of CODE_FILES) if (existsSync(join(dir, f))) out.push(f);
  return out.sort();
}

// Temp files an editor or `shopify theme dev` can leave on a theme (name.tmp.123, name~, .name.swp).
// They are nobody's work: one deploy copied empty *.tmp.* files from the theme into assets/ as someone
// else's new files, which voided the review stamp (Dec 2026). The theme-change compare skips them.
export const isTempName = (p) => /(\.tmp\.[^/]*|\.tmp|~|\.sw[nop]|\/\.#[^/]*|\/\.DS_Store)$/i.test(`/${p}`);

// base, remote, local: { file: hash } (a file missing from local or remote is absent from its map).
export function classify(base, remote, local) {
  const take = [], clash = [], unknown = [];
  for (const f of Object.keys(remote).filter((x) => !isTempName(x)).sort()) {
    const r = remote[f], l = local[f] ?? null;
    if (r === l) continue;
    if (!base) { unknown.push(f); continue; }
    const b = base[f] ?? null; // null: the file did not exist on the theme at the last sync
    if (r === b) continue; // only you changed it
    if (l === b) take.push(f); // only they changed it (or added it)
    else clash.push(f); // you both changed it
  }
  return { take, clash, unknown };
}
