#!/usr/bin/env bash
# Self-check for ~/.claude/statusline-command.sh — run: bash ~/.claude/statusline-selftest.sh
#
# Guards two things that broke before:
#   1. CC 2.1.336 changed context_window.used_percentage to mean "of the auto-compact
#      window" (400k), not "of the context window" (1M), so the line disagreed with
#      subagent rows and with context_window_size. The script now computes the
#      percentage itself from total_input_tokens / context_window_size.
#   2. JSON floats, which the schema types these fields as and bash arithmetic rejects.
#
# Uses floor (not round) to match subagent-statusline.sh's integer division.
# STATUSLINE_DEBUG keeps the script's debug capture away from the live payload file.
set -u
SL=/Users/sai/.claude/statusline-command.sh
export STATUSLINE_DEBUG="$(mktemp /tmp/statusline-selftest.XXXXXX)"
trap 'rm -f "$STATUSLINE_DEBUG"' EXIT
fails=0

# run <name> <json> <expected substrings...> — fails on mismatch or stderr
run() {
  local name="$1" json="$2"; shift 2
  local out err ok=1 want
  out=$(printf '%s' "$json" | bash "$SL" 2>/tmp/sl-selftest-err.txt | cat -v)
  err=$(cat /tmp/sl-selftest-err.txt)
  if [ -n "$err" ]; then echo "  stderr: $err"; ok=0; fi
  for want in "$@"; do
    case "$out" in
      *"$want"*) ;;
      *) echo "  missing: '$want'"; ok=0 ;;
    esac
  done
  if [ "$ok" -eq 1 ]; then printf 'ok   %s\n' "$name"
  else printf 'FAIL %s\n  got: %s\n' "$name" "$out"; fails=$((fails+1)); fi
}

# Same name and token count, both surfaces must print the same percentage.
parity() {
  local tokens="$1" want="$2"
  local main_row sub_row
  # Strip ANSI before grepping: the codes (ESC[0m, ESC[32m) contain digits that
  # would otherwise be picked up by the percentage match.
  main_row=$(printf '{"cwd":"/Users/sai/project","model":{"display_name":"Opus 5.5"},"context_window":{"total_input_tokens":%s,"context_window_size":1000000,"used_percentage":16}}' "$tokens" \
    | bash "$SL" 2>/dev/null | sed $'s/\x1b\\[[0-9;]*m//g' | grep -o 'ctx [0-9]*%')
  sub_row=$(printf '{"columns":120,"tasks":[{"id":"x","agentType":"Explore","status":"running","model":"claude-opus-5-5","contextWindowSize":1000000,"tokenCount":%s,"cwd":"/Users/sai/project"}]}' "$tokens" \
    | bash /Users/sai/.claude/subagent-statusline.sh 2>/dev/null | jq -r '.content' \
    | sed $'s/\x1b\\[[0-9;]*m//g' | grep -o 'ctx [0-9]*%')
  if [ "$main_row" = "$want" ] && [ "$sub_row" = "$want" ]; then
    printf 'ok   parity %s tokens -> %s on both surfaces\n' "$tokens" "$want"
  else
    printf 'FAIL parity %s tokens: main="%s" subagent="%s" want="%s"\n' "$tokens" "$main_row" "$sub_row" "$want"
    fails=$((fails+1))
  fi
}

base='"cwd":"/Users/sai/project","model":{"display_name":"Opus 5.5"}'

# The 2.1.336 regression: used_percentage says 16 (auto-compact), truth is 6.
run "fraction of context_window_size" "{$base,\"context_window\":{\"total_input_tokens\":63583,\"context_window_size\":1000000,\"used_percentage\":16}}" 'ctx' '6%' '(64k)'
run "ignores auto-compact used_percentage" "{$base,\"context_window\":{\"total_input_tokens\":100000,\"context_window_size\":1000000,\"used_percentage\":16}}" '10%' '(100k)'
run "floors a partial token"  "{$base,\"context_window\":{\"total_input_tokens\":15000,\"context_window_size\":1000000}}" '1%' '(15k)'
run "drops sub-1000 remainder" "{$base,\"context_window\":{\"total_input_tokens\":999,\"context_window_size\":1000000}}" '0%' '(999)'
run "clamps high"            "{$base,\"context_window\":{\"total_input_tokens\":2000000,\"context_window_size\":1000000}}" '100%'
run "zero tokens"            "{$base,\"context_window\":{\"total_input_tokens\":0,\"context_window_size\":1000000,\"used_percentage\":0}}" '0%' '(0)'

# Floats: bash arithmetic is integer-only, so jq must floor them first.
run "float tokens" "{$base,\"context_window\":{\"total_input_tokens\":63583.5,\"context_window_size\":1000000,\"used_percentage\":16}}" '6%' '(64k)'
run "float resets" "{$base,\"rate_limits\":{\"five_hour\":{\"used_percentage\":43.7,\"resets_at\":1796351779.5}}}" '5h' '44%'
run "float pct"    "{$base,\"rate_limits\":{\"seven_day\":{\"used_percentage\":19.6,\"resets_at\":1796351779}}}" '7d' '20%'

# Absent / wrong-typed fields must degrade silently, never error.
run "no context_window"        "{$base}" 'Opus 5.5'
run "null used_percentage"     "{$base,\"context_window\":{\"total_input_tokens\":63583,\"context_window_size\":1000000,\"used_percentage\":null}}" '6%'
run "zero context_window_size" "{$base,\"context_window\":{\"total_input_tokens\":10,\"context_window_size\":0}}" 'Opus 5.5'
run "string token count"       "{$base,\"context_window\":{\"total_input_tokens\":\"10\",\"context_window_size\":1000000}}" 'Opus 5.5'
run "float resets_at already past" "{$base,\"rate_limits\":{\"five_hour\":{\"used_percentage\":43.7,\"resets_at\":1796000000}}}" '5h' '44%'

# Same tokens, same percentage on the main line and the agent row.
parity 156683 "ctx 15%"
parity 63583  "ctx 6%"
parity 0      "ctx 0%"

printf '\n%s\n' "$([ "$fails" -eq 0 ] && echo "all passed" || echo "$fails FAILED")"
exit "$fails"