// Which scripts in this repo are the kit's, for the tests that scan scripts/.
//
// Exists because those tests read every file in scripts/ and failed in brand repos on scripts another
// tool had put there (Dec 2026, two brands). install.sh lists what it copies in .devote-kit-files.
// No list, or an empty one, means every file counts as the kit's: the kit repo itself has no list.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** @returns {(path: string) => boolean} whether a repo path with forward slashes is the kit's */
export function kitOwns(root) {
  const list = join(root, ".devote-kit-files");
  const files = existsSync(list) ? readFileSync(list, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  if (!files.length) return () => true;
  const own = new Set(files);
  return (path) => own.has(path);
}
