// Which commit holds each theme file as live last had it, for the guards' "already there" comparison.
//
// Exists because npm run qa compared with the theme as first pulled, which on a long-lived brand repo
// was years old (Dec 2026). Four guards failed on files other teams had put on live since, brought in
// by Live Sync commits and in no task's diff, so every push needed SKIP_QA=1 and nothing could be
// approved or released.
//
// A brand repo commits each pull of the live theme as "Live Sync ..." (stage-hotfix; npm run
// live-sync). Each file starts as it was at `base` (the theme as first pulled), and each Live Sync
// commit after `base` that changed it, newest last, puts live's copy in its place. Only the files a
// Live Sync changed move: a file the task added or edited before a later Live Sync, and that the sync
// left alone, keeps its older source, so the task's problems in it still fail. A Live Sync older than
// `base` is already in it. A "Staging Sync" pulls the task's own preview, so it is not live. A merge
// commit is never a Live Sync: whatever it brings in from another branch is that branch's code.
//
// Known holes, both lenient only in the files a Live Sync changed:
// - A Live Sync commit that also holds the task's own lines (a QA round that merges live's change
//   and the task's change to one file by hand, inside the Live Sync) passes those lines as live's.
//   Telling them apart would mean running each guard before and after every sync, too slow for a
//   check on every push. So a Live Sync commit holds the pull and nothing else.
// - Live Syncs on merged side branches are applied in commit date order, so a file one side synced
//   last week and the other side left alone keeps last week's live copy.
const LIVE_SYNC = /^Live Sync\b/;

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
  return { sources, syncs };
}
