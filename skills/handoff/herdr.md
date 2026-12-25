# /handoff Mode 1 in Herdr

Launch in Herdr, so the session shows in the user's agent list and keeps
running after this one ends. A space is one project or worktree and holds tabs:
work in a folder that is already open joins its space as a tab, and anything
else gets its own space. `herdr-app` drives the window and `hc` runs the
terminals; `herdr-app --skill` and `hc --skill` are their manuals.

The folder is chosen before launch, so the brief's sign-off is "The plan is
approved. Read it, then implement."

The target repo is chosen as in SKILL.md Mode 1: the current repo, unless the
plan's next step lives in another one. `<target>` below is that repo's root.

First ask the user one question: new worktree, the main checkout, or an
existing worktree? That gives `<folder>`:

- New worktree: Herdr has no command for this, so create it with git, where
  Herdr's own New worktree dialog would put it:

      git -C <target> fetch origin <default>
      git -C <target> worktree add --no-track -b <branch> <folder> origin/<default>

  `<folder>` is `~/.herdr/worktrees/<repo>/<branch>`, with slashes in the
  branch turned into dashes. If `~/.config/herdr-app/settings.json` sets
  `worktrees.directory`, use that in place of `~/.herdr/worktrees`.
  `--no-track` stops a later push from targeting `<default>`.

  Read `<default>` with `git -C <target> ls-remote --symref origin HEAD`,
  because a local `origin/HEAD` goes stale. If `<target>` is the current repo
  and this branch holds commits the plan builds on that the default lacks
  (`git log origin/<default>..HEAD`), start from the current branch instead of
  `origin/<default>` and say so in the brief.

  Nothing is installed in a new worktree, and ignored files such as `.env` are
  missing. Say so in the brief, so the next session installs dependencies first.
- Main checkout: the first entry of `git -C <target> worktree list`.
- Existing worktree: pick one from the same list. It includes worktrees that
  Orca created.

Next pick the space. Don't ask: the folder decides it, unless the user already
said where to open it. A new worktree always gets a new space. For the other
two, look for a space with a terminal in `<folder>`, given as an absolute path:

    folder="<folder>"
    herdr-app ls | jq -r --arg me "$HC_TERMINAL_ID" '
      [.spaces[] | select(.machine == null)]
      | sort_by([.tabs[].terminals[].terminal] | index($me) == null)[]
      | .id as $s | .tabs[].terminals[].terminal | "\($s) \(.)"' |
    while read -r space term; do
      dir=$(hc get "$term" | jq -r '.foreground.cwd // .cwd')
      root=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null || echo "$dir")
      [ "$root" = "$folder" ] && echo "$space" && break
    done

It prints the space's ID, trying this session's own space first, or nothing. It
compares where terminals are now, because a space's name is only a label and its
recorded `folder` is where it was created from.

Then launch, passing the brief through a quoted heredoc, which keeps newlines
and backticks intact. In the space it printed:

    herdr-app do tab.new --space "<space id>" --name "<short slug>" --folder "<folder>" --argv '["claude"]' --focus false --task "$(cat <<'EOF'
    <brief>
    EOF
    )"

If it printed nothing, or for a new worktree, use `space.new` with the same
arguments, minus `--space`.

`--focus false` leaves the user where they are; they switch to it when ready.
The command prints the new `terminal` ID, or an `error` and exits 1.

A printed ID only means the terminal opened, so check that Claude started:

    hc wait <terminal> --timeout 20

- `reason: timeout`: it is working on the brief.
- `status: blocked`: it is waiting for the user, usually to trust a repo that
  Claude hasn't opened before. Don't answer for them; tell them to open the
  session. The brief is submitted once they accept.
- `status: idle`: Claude may still be starting up. Run the same wait once more;
  if it is still idle, look with `hc read <terminal>` to see whether it answered
  the brief or never got it.
- Anything else: look with `hc read <terminal>`.

Report the space it opened in, the tab's name if it joined one, the folder and
branch, the terminal ID, and which of those happened. If the launch fails,
report the exact error, print the brief for the user to reuse, and stop. Don't
launch again without checking `herdr-app ls` for a space or tab that did open.
