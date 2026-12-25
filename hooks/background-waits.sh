#!/bin/bash
# Claude runs waits on GitHub, Vercel and Railway in the foreground, which locks the
# session until Ctrl+B. Flip the familiar ones to run_in_background so Claude is
# notified when they exit. Anything else long still moves at the BASH_MAX_TIMEOUT_MS cap.
input=$(cat)
[ "$(jq -r '.tool_input.run_in_background // false' <<<"$input")" = true ] && exit 0
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
has() { /usr/bin/grep -qE "$1" <<<"$cmd"; }
W='(^|[^[:alnum:]_])'
if has 'gh[[:space:]]+pr[[:space:]]+checks[^;|&]*--watch|gh[[:space:]]+run[[:space:]]+watch' ||
   has "${W}sleep[[:space:]]+([3-9][0-9]|[0-9]{3,})([^[:alnum:]]|\$)" ||
   has 'until[[:space:]]+\[[[:space:]]+"?\$\(date' ||
   { has "${W}(for|while|until)[[:space:]]" && has "${W}sleep[[:space:]]" && has "${W}(gh|vercel|railway)[[:space:]]"; }; then
  # A background timeout is a kill limit, not a foreground cap: drop Claude's so the 30-minute default applies.
  jq -c '{hookSpecificOutput: {hookEventName: "PreToolUse", updatedInput: (.tool_input | del(.timeout) + {run_in_background: true})}}' <<<"$input"
fi
