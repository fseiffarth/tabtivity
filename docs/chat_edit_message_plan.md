# Editing an earlier message in the Chat

Status: built 2026-12-22, never run live. All seven Chat CLIs have a walk, proven
on the real binaries against stubs. Open items: `todo/group-s-agents.md`.

## Fixed decisions

- The pencil on a sent prompt puts its words in the composer under an "Editing
  an earlier message" bar. Nothing changes in the CLI until Send; Cancel only
  drops the bar.
- Send walks the CLI's **own** way back to before that prompt
  (`mobile-web/src/terminal/rewind/<cli>.ts`), then sends the edited words the
  ordinary way. The later turns leave the active conversation.
- **Files are never changed.** A CLI whose way back also reverts files is used
  only through a route that leaves them; with none, it is not offered.
- We never edit a CLI's session store ourselves: replaying old reasoning after
  a changed message is what the API refuses.
- A walk that fails sends nothing; the words stay in the composer.
- Desktop and phone share the walks. Vibe has no Chat transcript: not offered.

## Per-CLI contract

`RewindWalk` in `rewind/types.ts`. Before the first key: the CLI is at its idle,
empty input box, else `busy`. Every key waits for a sign read off the screen;
no blind sleeps as proof. The landing row is checked against the prompt's words
**and** its place counted from the newest. On any doubt, back out to the input
box and answer `not_found`, or `stuck` when that cannot be confirmed. On success
the box is left empty (CLIs put the old prompt back in it).

After a walk and the next prompt, the transcript reader must show the new
branch only: the prompt and everything after it gone, everything before kept.

## Per-CLI agent brief

1. Probe the installed version's binary with `scripts/verify-cli/` (README
   there; binaries under `tmp/verify-cli/<cli>/bin-*`, private tmux, scratch
   HOME, stub servers). Never use, read or copy the user's logins, homes or live
   tabs. Never start the app. If the CLI cannot be probed without a login, say
   so and leave its walk `null`; do not write a walk from docs alone.
2. Cover: inline and full-screen renderers where the CLI has both; 120, 60 and
   42 columns; two prompts with the same text; a multi-line and a long prompt;
   the first prompt of the session; the newest prompt; a prompt far enough back
   to scroll the picker; a slash command between prompts; a resumed session.
   Prove a file the agent wrote after the prompt stays as it was.
3. Save the probe as `scripts/verify-cli/<cli>/rewind.py` (extend one that
   exists), with a line in that README.
4. Write `mobile-web/src/terminal/rewind/<cli>.ts` (header: what was probed, on
   which version) and `src/__tests__/mobile/ChatRewind<Cli>.test.ts` over a fake
   driver replaying real captured frames, failure paths included.
5. Read the store after a rewind plus a new prompt. If the transcript reader
   still shows dropped turns, or the tab's session binding would lose a new
   session id, fix it in the CLI's own Rust module with tests.
   `agent_transcript.rs` and `agent_session.rs` may not grow a single line
   (size budget): put code in the sibling module.
6. Shared working tree: other agents edit it now. Touch only your CLI's files
   and the smallest hook you need. No commits, stash, checkout, `cargo fmt`, no
   gates script, no subagents. Run your own vitest file, `npx eslint` on your
   files, and `cargo test -q -p tabtivity --lib <filter>` if you changed Rust. Stop only
   processes you started.
7. Report under 400 words: what the CLI offers, exact key sequence and screen
   signs, whether files stay, what each probe case did, store effect, files
   changed, test results, anything not verified. Do not edit the plan, i18n,
   file maps or untested register: list what they need.
