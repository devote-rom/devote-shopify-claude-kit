// Which commit holds each theme file as live last had it, for the guards' "already there" comparison.
//
// Exists because npm run qa compared with the theme as first pulled, which on a long-lived brand repo
// was years old (Dec 2026). Four guards failed on files other teams had put on live since, brought in
// by Live Sync commits and in no task's diff, so every push needed SKIP_QA=1 and nothing could be
// approved or released.
//
// A brand repo commits each pull of the live theme as "Live Sync ..." (stage-hotfix; npm run
// live-sync). Each file starts as it was at `base` (the theme as first pulled), and each Live Sync
// commit after `base` that changed it, newest last, puts live's copy in its place. A Live Sync older
// than `base` is already in it. A "Staging Sync" pulls the task's own preview, so it is not live. A
// merge commit is never a Live Sync: whatever it brings in from another branch is that branch's code.
//
// A file the branch's own newest Live Sync (the newest on HEAD's first-parent line) left alone is
// live's too when it is exactly as it was on master where that sync's branch left it (the nearest
// merge base of the sync and master, main, origin/master or origin/main). A newer Live Sync that
// changed the file, on a merged side branch, still wins. Releases reach master
// through release merges, not Live Syncs, so on a long-lived repo most of live came in that way and
// a fresh hotfix from master failed four guards on files it never touched (Dec 2026). Two things
// vouch for such a file: master holds only finished releases, and the pull found it the same as live.
// A file the branch changed before the sync (a QA round's own work, which the sync put back after the
// pull, or an unfinished release merged into the hotfix) differs from master there, so it is not
// live's. When the sync is on master itself (work committed straight to master), or there is no
// master or main branch, there is nothing to tell the branch's work from master's, and only the
// files a Live Sync changed count.
//
// Known holes, all lenient:
// - A Live Sync commit that also holds the task's own lines (a QA round that merges live's change
//   and the task's change to one file by hand, inside the Live Sync) passes those lines as live's.
//   Telling them apart would mean running each guard before and after every sync, too slow for a
//   check on every push. So a Live Sync commit holds the pull and nothing else.
// - Live Syncs on merged side branches are applied in commit date order, so a file one side synced
//   last week and the other side left alone keeps last week's live copy.
// - A file the pull did not read (.shopifyignore, --only, a file live lacks kept with --nodelete)
//   counts as master has it. Master holding a release that never went live is the only way that
//   lets a problem through.
const LIVE_SYNC = /^Live Sync\b/;
const MASTER = ["refs/heads/master", "refs/heads/main", "refs/remotes/origin/master", "refs/remotes/origin/main"];

const blobs = (git, commit, dirs) => {
  const out = new Map();
  for (const line of git(["ls-tree", "-r", "-z", commit, "--", ...dirs]).toString("utf8").split("\0").filter(Boolean)) {
    const tab = line.indexOf("\t");
    out.set(line.slice(tab + 1), line.slice(0, tab).split(" ")[2]);
  }
  return out;
};

/** Where the sync's branch left master (the nearest of the master and main refs there are), or null when the sync is on master or there is none. */
function masterBelow(git, sync) {
  const at = [];
  for (const ref of MASTER) {
    let tip;
    try { tip = git(["rev-parse", "--verify", "-q", `${ref}^{commit}`]).toString().trim(); } catch { continue; }
    try { at.push(git(["merge-base", sync, tip]).toString().trim()); } catch { continue; }
  }
  const self = git(["rev-parse", sync]).toString().trim();
  if (!at.length || at.includes(self)) return null;
  const behind = (c) => Number(git(["rev-list", "--count", `${c}..${self}`]).toString().trim());
  return at.reduce((a, b) => (behind(b) < behind(a) ? b : a));
}

/**
 * @param {(args: string[]) => Buffer} git runs git in the theme's folder
 * @param {string} base the commit of the theme as first pulled
 * @param {string[]} dirs theme folders, relative to that folder
 * @returns {{ sources: Map<string, string|null>, syncs: string[] }} each file's commit (null: removed), and the Live Syncs used, oldest first
 */
export function liveSyncedSources(git, base, dirs) {
  const sources = new Map();
  for (const f of git(["ls-tree", "-r", "-z", "--name-only", base, "--", ...dirs]).toString("utf8").split("\0").filter(Boolean)) sources.set(f, base);
  const syncs = [];
  // One git call: each commit is \x01<sha>\t<subject>\0, then <status>\0<path>\0 for each file it changed.
  const log = git(["log", "-z", "--reverse", "--date-order", "--no-merges", "--no-renames", "--relative", "--name-status", "--format=%x01%H%x09%s", `${base}..HEAD`, "--", ...dirs]);
  for (const entry of log.toString("utf8").split("\x01").slice(1)) {
    const [head, ...rest] = entry.split("\0");
    const tab = head.indexOf("\t");
    if (!LIVE_SYNC.test(head.slice(tab + 1))) continue;
    const sha = head.slice(0, tab);
    const changed = rest.map((x) => x.replace(/^\n/, "")).filter(Boolean);
    for (let i = 0; i + 1 < changed.length; i += 2) sources.set(changed[i + 1], changed[i] === "D" ? null : sha);
    syncs.push(sha);
  }
  const own = new Set(git(["rev-list", "--first-parent", "HEAD"]).toString().trim().split("\n"));
  const at = syncs.findLastIndex((c) => own.has(c));
  const below = at >= 0 && masterBelow(git, syncs[at]);
  if (below) {
    const newer = new Set(syncs.slice(at + 1));
    const onMaster = blobs(git, below, dirs);
    for (const [f, blob] of blobs(git, syncs[at], dirs)) if (onMaster.get(f) === blob && !newer.has(sources.get(f))) sources.set(f, syncs[at]);
  }
  return { sources, syncs };
}
