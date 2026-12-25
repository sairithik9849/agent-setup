# claude-code-setup

A backup of my [Claude Code](https://claude.com/claude-code) and [Herdr](https://herdr.dev) setup.

The live files are in `~/.claude`, `~/.agents` and `~/.config`. This repo holds copies. There is no sync script. I ask Claude to sync or restore, and Claude follows the steps below.

## Sync this repo from the live files

This repo is public. `CLAUDE.local.md`, which is not committed, lists what to strip from the copies. If that file is missing, stop and ask me.

1. Copy these from `~/.claude` to the repo root: `CLAUDE.md`, `settings.json`, `keybindings.json`, `statusline-command.sh`, `statusline-selftest.sh`, `subagent-statusline.sh`, `hooks/`, `mods/`, `themes/` and `skills/`. Skip `mods/*/.claude-plugin/types`, `skills/.trash` and `skills/synced`.
2. Copy `~/.agents/skills` to `agents/skills`, and `~/.agents/.skill-lock.json` to `agents/skill-lock.json`.
3. Most live skills are symlinks. Commit the real files behind them, never the links (`rsync -aL`). Two groups of skills also read files outside their own folders, so copy these too:
   - The five `*-tools.md` files that PStack's `how`, `why` and `teach` read. They go in `poteto-mode/references`, inside both `skills/` and `agents/skills/`.
   - Matt's `skills/productivity/teach` folder, which `teach-lesson` reads. It goes in `agents/sources/matt-pocock`.
   - Then update the commits under [Skill sources](#skill-sources).
4. From `~/.config/herdr-app`, copy these to `herdr/app`:
   - `keys.json` and `settings.json`
   - every layout and mod that has no entry in `installed.json`, because Herdr installs the others itself
   - `icons`, `teams`, `requesters`, `agent-session-hook.py` and `shell-accounts.sh` from `ranch/`
   - `files-plus`, `pr-panel` and `agent-inspector` from `data/`
5. In every mod, skip `*.d.ts`, `jsconfig.json` and `__pycache__`.
6. Update the keys already in `herdr/shared-preferences.json` from `~/.config/herdr-app/shared.json`. The rest of that file is runtime state.
7. Copy `~/.config/herdr-core/templates` to `herdr/herdr-core-templates`, and `~/.claude/herdr-status-snapshot.py` to `herdr/`.
8. If a new mod came from someone else's repo, add its license under `herdr/licenses`.
9. Strip what `CLAUDE.local.md` lists, then search every changed file for tokens, email addresses and project names.
10. Show me what changed, commit, and ask before pushing.

Never copy `~/.config/herdr-app/ranch/accounts`, `ranch/accounts.json`, `~/.zshrc`, session transcripts or plugin caches.

## Restore on a new Mac

Before copying over a file that already exists, show me the difference.

1. If the username is not `sai`, replace `/Users/sai` in `settings.json`, `statusline-selftest.sh` and `skills/model-chat/SKILL.md`.
2. Install the Xcode command line tools, `jq` and `node`. The status lines and several Herdr mods need them.
3. Copy the root files and folders from sync step 1 to `~/.claude`.
4. Copy `agents/skills` to `~/.agents/skills`, and `agents/sources` to `~/.agents/sources`.
5. Copy `agents/skill-lock.json` to `~/.agents/.skill-lock.json`.
6. Start Claude Code. It reinstalls the plugins that `settings.json` lists.
7. Install Herdr with `curl -fsSL https://releases.herdr.dev/app/install.sh | sh`. It goes in `~/Applications`, where the light icon mod looks for it. Open it once, wait for the welcome screen, and quit it.
8. Copy the contents of `herdr/app` into `~/.config/herdr-app`, without deleting what is there.
9. Merge the preferences while Herdr is closed:

   ```bash
   cd ~/.config/herdr-app
   jq -s '.[0] * .[1]' shared.json ~/claude-code-setup/herdr/shared-preferences.json > shared.json.new
   mv shared.json.new shared.json
   ```

10. Copy `herdr/herdr-core-templates` to `~/.config/herdr-core/templates`, and `herdr/herdr-status-snapshot.py` to `~/.claude`.
11. Add the line in `herdr/zshrc-line.sh` to `~/.zshrc`.
12. For notifications that open the agent when clicked, clone [herdr-ranch](https://github.com/allen-hsu/herdr-ranch) and run `integrations/notifier/build.sh`. Do not run its `install.sh`, which would overwrite the restored mods.
13. Open Herdr. Run `herdr-app status` and `herdr-app check` on each mod. Both should report no errors.

On 2026-12-25, Claude tested opening Herdr, steps 8 to 10 and step 13 in a separate home folder, with herdr-app 0.1.21 and hc 0.1.23.

### What I have to do by hand

- Sign in to Claude Code, Codex, GitHub and the accounts in Herdr.
- Set `GITHUB_PERSONAL_ACCESS_TOKEN`, `LINEAR_API_KEY` and `SUPABASE_ACCESS_TOKEN` in `~/.zshrc`.
- Copy `CLAUDE.local.md` and the private files it lists from the old Mac. `settings.json` blocks the claude.ai connectors for Linear, Supabase, Railway, Slack, Loops and Wispr Flow, because a private plugin replaces them.
- Clone project repos and add the sidebar folders in Herdr again.

## Skill sources

The skills here are full copies, so a restore downloads nothing. To update one, copy the newer version from its repo.

- [mattpocock/skills](https://github.com/mattpocock/skills), copied at commit `4cf254eb8ad1036500595515332f8b3030c25cce`
- [michael-denyer/pstack-claude](https://github.com/michael-denyer/pstack-claude), copied at commit `843f044e93e711ab78a4dbbf617570ca0873f676`

## Other people's work

Most of the Herdr mods come from [herdr-ranch](https://github.com/allen-hsu/herdr-ranch) and [herdr-powertools](https://github.com/stefanoginella/herdr-powertools), some with my changes. Both use the Apache License 2.0. Their licenses are in `herdr/licenses`, and the licenses for copied skills are in `agents/licenses`.
