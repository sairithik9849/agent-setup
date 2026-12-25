---
name: teach-lesson
description: Learn a topic over several sessions, with sourced lessons and a record of what you've learned.
disable-model-invocation: true
argument-hint: "What would you like to learn about?"
---

Read `~/.agents/sources/matt-pocock/skills/productivity/teach/SKILL.md` and follow it. Its `*-FORMAT.md` links resolve from that folder. Where it says `/teach`, it means this skill; the `teach` skill is a different one that explains existing code.

The teaching workspace is a folder of its own, never a code repo. If the current directory is inside a git repo, or isn't already a teaching workspace (no `MISSION.md`), propose `~/Learning/<topic>` and use it once the user agrees.
