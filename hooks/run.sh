#!/bin/sh
# Starts one of the plugin's hooks: sh run.sh <hook name without .mjs>
#
# Claude Code only takes exit 0 or 2 from a hook. Anything else shows the person "A hook of the
# devote-shopify plugin gave no usable answer, so it didn't check this action" on every command.
# A teammate saw that twice per command in T3 Code (30 Nov 2026). Both Bash hooks failing at once
# points at `node` itself: an app started from the Dock does not get the PATH a terminal has, so
# Node from Homebrew, nvm, Volta or fnm is not found (exit 127). Before this, a hook's own error
# was shown for a second and then lost; now it is in the log below.
#
# So this finds Node where those installers put it, runs the hook, and passes through exit 0
# (with any JSON answer) and exit 2 (a block). Any other failure is written to
# ~/.claude/devote-shopify-hooks.log and the hook lets the action through, which is what the
# hooks already do on anything they cannot read: the brand repo's ship gate is the hard stop.
# DEVOTE_NODE_CANDIDATES (one path per line) replaces the search list; the tests use it.

dir=$(cd "$(dirname "$0")" && pwd)
hook="$1"
log="${HOME:-/tmp}/.claude/devote-shopify-hooks.log"

note() {
  mkdir -p "$(dirname "$log")" 2>/dev/null
  printf '%s %s: %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$hook" "$1" >> "$log" 2>/dev/null
  # Keep the log short.
  if [ "$(wc -l < "$log" 2>/dev/null)" -gt 400 ] 2>/dev/null; then
    tail -n 200 "$log" > "$log.tmp" 2>/dev/null && mv "$log.tmp" "$log" 2>/dev/null
  fi
}

find_node() {
  if [ -n "${DEVOTE_NODE_CANDIDATES+x}" ]; then
    list="$DEVOTE_NODE_CANDIDATES"
  else
    command -v node 2>/dev/null && return
    list="/opt/homebrew/bin/node
/usr/local/bin/node
$HOME/.volta/bin/node
$(ls -d "$HOME"/.nvm/versions/node/*/bin/node 2>/dev/null | tail -n 1)
$HOME/.local/share/fnm/aliases/default/bin/node
$HOME/.fnm/aliases/default/bin/node
$HOME/Library/Application Support/fnm/aliases/default/bin/node
$HOME/.asdf/shims/node
$HOME/.local/share/mise/shims/node
$HOME/.local/bin/node
/c/Program Files/nodejs/node.exe"
  fi
  # One path per line, spaces kept, no globbing.
  set -f; old_ifs=$IFS; IFS='
'
  for c in $list; do
    if [ -n "$c" ] && [ -x "$c" ]; then IFS=$old_ifs; set +f; echo "$c"; return; fi
  done
  IFS=$old_ifs; set +f
}

node_bin=$(find_node)
if [ -z "$node_bin" ]; then
  note "Node.js not found, hook skipped"
  if [ "$hook" = "session-start" ]; then
    root="${CLAUDE_PROJECT_DIR:-$PWD}"
    if { [ -d "$root/sections" ] && [ -d "$root/layout" ]; } || [ -f "$root/shopify.app.toml" ] || [ -f "$root/DEVOTE-KIT.md" ]; then
      echo "The Devote Shopify kit's checks cannot run on this computer because Node.js was not found. Tell the person in one line to install the LTS version from nodejs.org and start a new session, before any theme or app work."
    fi
  fi
  exit 0
fi

# Hooks that start npm or the Shopify CLI need Node's folder on PATH too.
PATH="$(dirname "$node_bin"):$PATH"
export PATH

err=$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/devote-hook-$$.err")
"$node_bin" "$dir/$hook.mjs" 2>"$err"
code=$?
case "$code" in
  0) cat "$err" >&2 ;;
  2) cat "$err" >&2; rm -f "$err"; exit 2 ;;
  *) note "exit $code with $node_bin: $(tr '\r\n' '  ' < "$err" | cut -c 1-600)" ;;
esac
rm -f "$err"
exit 0
