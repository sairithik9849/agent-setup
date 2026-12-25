# $handoff in Codex in the ChatGPT desktop app

Use the app's native chat tools. Start or message another chat only at the
user's request.

Use items 1–3 under **The brief** in SKILL.md. Add what is done, what remains,
and the next action the user authorized. Mention pending decisions or
approvals. Link to artifacts the destination can access. Use the redacted brief
as the destination prompt, without printing it in this chat.

- **New chat.** A bare `$handoff` is the new-chat shortcut. For repo work, use
  `list_projects` to find the matching saved Codex project, then call
  `create_thread` with that project. Use its local checkout by default. Request
  a worktree only when the user asks for one and the project is a Git repo. If
  the brief depends on branch state or uncommitted changes, verify the chosen
  checkout has that state or resolve which state to start from with the user.
  Use a projectless chat for work without a repo. If the required repo has no
  matching saved project, ask the user where the work should continue.
- **Existing chat.** Use `list_threads` to find the named chat. For `recent` or
  an ambiguous match, show candidates by their exact titles and let the user
  choose. Search the relevant Codex or ChatGPT history if the recent list
  has no match. Once the user authorizes sending to the resolved chat, call
  `send_message_to_thread` with its ID and, for Codex, its host ID when available.
- **Report delivery.** For a new chat with `threadId`, check startup with
  `wait_threads` and include `::created-thread{threadId="..."}` on its own line
  in the final reply. If setup is queued with only `clientThreadId`, report that
  state and use `::created-thread{clientThreadId="..."}` instead. For an existing
  chat, report the destination and whether the send succeeded. Report tool
  errors without claiming delivery.

Reserve `handoff_thread` for moving another Codex chat between environments.
If the required desktop tools are unavailable, give the user the brief here and
explain which action is blocked.
