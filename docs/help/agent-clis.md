---
id: agent-clis
title: AI agent CLIs — install, sign in, open
keywords: [agent, cli, install, claude, codex, gemini, npm, node, manage clis, sign in, login, api key, resume, custom agent, skills, cloud session, teleport, worktree, chat view]
related: [claude-code, codex, gemini-cli, local-models, scheduled-prompts, root-console]
---

Tabtivity runs AI coding agents as terminal tabs. It does not bundle them: each
agent is its vendor's own command-line tool (CLI), installed once per machine.
Tabtivity detects installed CLIs, offers them in every `+` menu, and resumes
their conversations after a restart where the CLI allows it.

## Rename your agent tab and leave notes through MCP

Every local agent tab receives a separate cockpit MCP (CLIs that do not list
it as their own tool reach it through the `tabtivity-mcp` command). Ask the agent to call `tab_rename` with a short `label`; it can
rename only its own tab. The name is saved and appears in the cockpit and on
your phone. An optional `expectedLabel` prevents overwriting a changed name.
The session and focus stay as they are.

The same lane lets an agent describe its own work. `tab_get_info` reads its
label and notes; `tab_set_activity` publishes one short line (up to 160
characters) and `tab_set_handoff` leaves a note with a summary, the checks it
ran and what remains. The cockpit shows the activity line under the agent's
row, tagged **Agent says**, for 30 minutes while its machine is reachable, and
the handoff in the detail pane. They are the agent's own words: they are
plain text, never change what the app detects, and cannot approve, verify or
start anything. A restarted agent starts without the previous line; the
handoff stays. `tab_set_results` lists files the agent produced, as a label and
a path inside the project (up to 8). They appear below the handoff as plain
text; nothing is read or previewed until you click one, and then it opens in a
viewer tab only if it still lies inside the project folder. A file that is not
there shows as **Unavailable**. Results work for projects whose files are on
this computer, not for the Root console, boxes, remote or worker-hosted
projects. `tab_set_progress` reports plan steps (up to 8, each pending, active
or done); they show in the detail pane as words, and a report older than 30
minutes, from an earlier run of the agent or while its machine is down is
labelled a past report ("was in progress"), never as running.
`tab_set_blocker` states in one line what is in the agent's way; it replaces
the activity line under the agent's row, marked as reported by the agent, for
30 minutes, and does not change the **Needs you** count or the state the app
detects. `tab_set_verification` lists the checks the agent says it ran or still
owes (passed, failed, pending or not run, with an optional note); the detail
pane words it as reported by the agent at a time, and the app runs or verifies
nothing. `tab_request_attention` is how an agent says it cannot go on without
you: one question (up to 500 characters) that shows in **Needs you** as **Agent
asks**, in the status bar's cockpit badge and in the detail pane. It is only a notice, with
no options or answer: clicking it opens that tab's conversation, where you
answer as usual, and **Dismiss** hides it for good (the same question sent
again stays hidden). A tab the app already detects as asking is counted once.
A question disappears after 24 hours, when the agent is restarted or when the
tab is closed. `tab_add_milestone` records one finished milestone in a line;
the detail pane lists the last 20, and **While you were away** shows the ones
reported while you were gone, marked as agent-reported with the time the app
received them. Agents are limited to 30 calls a minute.

Manage CLIs → Tabtivity tools → **Let agents rename their own tab and leave notes
(Cockpit MCP)** is on by default. Turning it off refuses running tabs' calls
too. Turn it on before launching a new agent to give that agent the tools.
Existing MCP tools retain their separate permissions. Tabby keeps its web and
help tools.

## Switch Tabtivity's tools off for one project

Right-click a project's pill and choose **Tabtivity tools…**: one switch per
MCP server Tabtivity hands that project's agent tabs (Cockpit, Help,
Scheduled prompts, Push/release/CI, PDF markup questions, Printing, Tab
messages). A server switched off is not given to the project's new agent tabs,
and a running tab's next call to it is refused; Help stays in a running tab
until it restarts. Other projects keep their tools. The switches in **Settings
→ Agents → Tabtivity tools** still apply to every project: a server off there
stays off whatever the project says. The project's choice is kept in
Tabtivity's own project list, never in the project folder.

## Let agent tabs of a project message each other

Local agent tabs of one project can leave each other short messages through
the tab messaging MCP (`tabtivity-mcp call tabs …` for CLIs that do not list it
as their own tool). Ask an agent to list the other tabs (`tabs_list`), send
one of them a message (`tabs_send`) or read its inbox (`tabs_inbox`). A
message is plain text up to 4,000 characters for one tab, or for all tabs of
the same kind at once (`to: all`, a post on the project's board). It stays
unread until the recipient acknowledges it and is kept across an app restart:
a read message goes after 24 hours, an unread one or a board post after 7
days. Each message says who wrote it: another agent tab, you (typed in the
app) or the app itself (an event such as a claim overlap). A chain of agent
tabs answering each other stops after six hops unless you speak.

To keep tabs out of each other's way, an agent can say which files or
folders it works on (`tabs_claim`, four hours, ended when its tab closes) and
see which files each tab has changed and not yet committed (`tabs_files`).
`tabs_list` also shows each tab's turn state and its current activity line.
A claim is a courtesy: nothing is locked, and an overlap only tells the
earlier tab.

Each local agent tab also holds three skills that walk the agent through
these tools when it needs them: `tabtivity-tabs` (claims, messages, helpers),
`tabtivity-markup` (handling your markup rounds) and `tabtivity-git` (push,
CI, release). In Claude they are also slash commands, such as `/tabtivity-tabs`.

A message reaches the other agent as written by another agent tab, never as
your prompt. The other agent learns of it when it reads its inbox. A Claude,
Codex or Copilot tab also gets one short fixed hint ("read your inbox") beside
your next prompt, and while it is working, after its next finished tool: at
most one a minute, and never the message text. An Antigravity tab (1.5.2 or
newer) gets the same hint before its next call to the model. Other agents hear of a message
only when they read their inbox or you press Deliver. To prompt an idle tab to
read its messages, open its row in the cockpit: **Messages** lists every
message it sent or received, as written, and **Deliver** queues a fixed
"read your inbox" notice that is typed once the tab is idle; the message text
itself is never typed. The fold also lists the board posts that tab can read,
your own posts to it (marked **You**) and the app's events about it, and
**Open board** jumps to the project's Board (below). **Clear** removes the
project's messages. The tab's
hover card shows how many are unread.

The whole project's traffic is on its **Board**: open the cockpit's **Projects**
view and expand the project's row (the arrow before its name). The Board lists
what each tab claims, with a warning where two tabs claim or changed the same
path; then one timeline, oldest first, of board posts, your own posts (marked
**You**), messages between tabs and the app's events, each with sender,
recipient and whether it was read; then a box to write to all tabs or to one
tab. What you post there is stored as yours: the tabs read it in their inbox
and weigh it like a prompt from you, idle tabs are asked to read it with the
same fixed notice as Deliver, and your text is never typed into a tab. While a
chain of agent replies is running, or after you pressed **Stop**, the row
shows **round n of 6** with **Stop** (no tab is woken by a message until you
type into a tab, post, or press **Resume**; messages still arrive) and
**Resume**.

An agent tab can also ask for a **helper**: another agent CLI or model that
works on one task in the project's folder. A card appears at the bottom of the
window with the tab, the project and each request: the task exactly as the
agent wrote it (it is the agent's text, not yours), the CLI and a model you may
change, and **Approve** or **Reject** for each request or for all of that
tab's at once; **Later** puts the card off until another request arrives.
Nothing starts until you approve, and the asking tab finds the outcome in its
inbox. A tab may have four requests waiting and four helpers running, a
project six running, and a helper cannot ask for a helper. In Manage CLIs, a
per-project switch (off by default) starts requests inside those limits
without a card. An approved helper starts as an agent session of its own, in
the same fence and with its CLI's own permission mode, but it is never a tab:
it is not in the tab bar, the layout or any count. It reads its task as a
message from the asking tab (the app types only the fixed "read your inbox"
sentence for it), answers that tab by message, and the asking tab is told when
the helper's turn ends and then goes on by itself, also with the wake switched
off. Such a conversation obeys the same six-round bound and **Stop** as tab
messages. Closing the asking tab ends its helpers; a helper does not come back
after a restart.

A running helper shows in the asking tab's Chat where that CLI's own
subagents show: a pill in the dock under the chat and a row in the Subagents
list, on any CLI, also after the tab's own turn ended. Open it to read its
conversation. With it open, the message box writes into the helper's own
session (not the asking tab's), **Stop** stops its turn, **Terminal** shows its
own screen in a window (for a sign-in or a permission question its CLI asks),
and **End** closes it. The phone lists and reads a helper like any subagent but
takes no words for it.

When a helper's CLI asks a question that needs you (a permission or a choice),
its pill and its Subagents row show the same needs-you mark as a tab, and the
asking tab does too, in the tab bar and the cockpit: answer it in the helper's
**Terminal**. The phone marks the helper's row and takes no answer. Only CLIs
that report their turn to the app show it (Claude, Codex once its hooks are
trusted, Copilot, Antigravity, OpenCode); a helper on another CLI waits
unmarked.

Only tabs of the same project on this computer reach each other. Tabs of
another project, box tabs, the Root console, Tabby, and remote, worker and VM
tabs do not. On Linux, the agent tabs of a project that runs in a container
join too, through a socket the app mounts read-only into that project's own
container (only for a container created while this window is running, and
only if `curl` is in the image): they use it with `tabtivity-mcp call tabs …`,
nothing else of the app is reachable that way, and a container whose network
is set to none stays out. Inside one container the tabs identify
themselves by their token alone, so a container tab could pose as another
tab of the same container; it cannot reach another project or the other kind
of tab. In a project set to **Local models only**, its
local tabs reach only each other; elsewhere local-model tabs and cloud agent
tabs never mix. An agent is limited to 30 sends (10 of them board posts), 60 claims,
30 file reads and 120 list or inbox calls an hour.

Manage CLIs → Tabtivity tools → **Let agent tabs of a project message each other
(MCP)** is on by default; off, running tabs' calls are refused. Below it, each
project has an off-by-default switch to wake idle tabs: with it on, a tab that
gets new unread messages is sent the fixed notice by itself once idle, at
most twelve times an hour.

## Install an agent CLI

1. Open the **Agents** view of the Cockpit window (the status bar's Agents
   button) — or hover the **Models & agents** button in the status bar (chip icon)
   and pick **Manage CLIs…**. The same list is also in **Settings → Agents →
   Manage CLIs**.
2. Find the agent. Installed ones are listed first; use the search box for
   the rest.
3. Click **Install <name>**. Tabtivity runs the vendor's official installer and
   streams its output right there. Alternatively click **Run in terminal** to
   run the same command in a visible terminal tab (in the root console), where
   you can answer prompts such as a sudo password.
4. When it finishes, the agent shows as installed. If not, click
   **Re-check**; a fresh terminal may be needed so the install folder is on
   PATH.
5. Open a project, click `+` on its tab bar and pick the agent.

For npm-based agents, a **Run with sudo** button is offered too. Use it only
when Node.js was installed system-wide (not with nvm) and npm fails with a
permission error (EACCES).

On Windows an installer may add its folder to your account's `Path`. Tabtivity's
copies are for Tabtivity only, so it takes those entries out again after the
install, and once more at launch; your own entries stay as you wrote them.

On a remote project, the same panel can install an agent onto a chosen remote
machine instead of this one.

## Keep agent CLIs up to date

Each installed CLI's card has **Check for update**: one request to the registry
its vendor publishes to (npm, PyPI or GitHub; for Cursor, the build named in its
installer), only when you click. A newer release turns the card's version chip
into `current → latest`; click it to run the installer again. The head of the
Installed list has **Check all for updates**, which asks for every installed CLI
at once, and then **Update all (N)**, which runs the installer of each CLI with a
newer release one after another, each with its own log; a failure stays on its
card. The settings card at the top of Manage CLIs has **Check for new releases
daily** (on by default), which asks the same feeds (and Ollama's and
Tabtivity's own, see Settings → Updates) once a day on its own and installs
nothing. Inside an agent tab's
sandbox a CLI cannot update itself, so Cursor's own updater is switched off
there: update it from Manage CLIs.

After an install or update that worked, Tabtivity removes what the installer
leaves behind: older Codex releases (the current one, the one before it and any
still running stay) and the installers' own npm and uv download caches.

**Default model and effort.** Each installed CLI's card in Manage CLIs has a
**Default model and effort** fold: pick (or type) the model ID or alias and an
effort level, then **Save defaults**; **Use CLI defaults** resets. It applies to
new sessions in every project and the root console, including tabs opened from
your phone; resumed conversations, a model you chose in the tab and local
models keep their own. A CLI that picks its own model, or has no startup option
for it, says so. (The Chat's model list has the same setting under **Default
for new tabs**.)

**Package caches.** Each project's agents have their own home, so packages that
npm, uv, pip, Playwright or Go download there are kept once per project. With
**Clear large package caches of agents** (the settings card at the top of Manage
CLIs, on by default) Tabtivity measures them while it runs and, at its next
start, deletes them for a project that holds more than 2 GB of them or was not
used for 30 days. The tools download them again when needed, so the first use
afterwards needs the network and takes longer. A project whose session kept
running since the last start is skipped. Conversations, memory, logins, settings
and installed tools are never touched. What a CLI's own installer downloaded is
deleted after every install or update and at every start, whatever the switch
says.

## Prerequisite: Node.js for npm-based agents

Claude, Codex, Antigravity, Mistral, Kiro, Cursor, OpenCode (Linux/macOS),
Droid and several others install with their own script and need no Node.js.
Gemini, Copilot, Qwen, Cline, Auggie, Continue, CodeBuddy, Crush, Amp and
Pi install with `npm install -g` and need Node.js 24 or newer.

When npm is missing, Manage CLIs shows a Node.js helper at the top. When
Node is older than that, the same helper shows only in the card of a CLI whose
install npm refused for it (`EBADENGINE`); an older Node is fine otherwise:

- Linux/macOS: installs nvm and the current Node LTS for your user (no
  administrator rights): `curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash`, then `nvm install --lts`, and
  `nvm alias default "$(nvm current)"`: the new version becomes nvm's default
  (an older default would otherwise still count), so your own terminals use it
  too.
- Windows: `winget install OpenJS.NodeJS.LTS`.

Click **Run in terminal**, wait for it to finish, then **Re-check**.

## The main agents

| Agent | Command | Linux / macOS install | Windows install |
|---|---|---|---|
| Claude (Claude Code) | `claude` | `curl -fsSL https://claude.ai/install.sh \| bash` | `irm https://claude.ai/install.ps1 \| iex` (PowerShell) |
| Codex | `codex` | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `irm https://chatgpt.com/codex/install.ps1 \| iex` |
| Google Gemini | `gemini` | `npm install -g @google/gemini-cli` | same |
| Google Antigravity | `agy` | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `irm https://antigravity.google/cli/install.ps1 \| iex` |
| Mistral (Vibe) | `vibe` | `curl -LsSf https://mistral.ai/vibe/install.sh \| bash` | Install Vibe in the Ollama Models panel (installs uv, then `uv tool install mistral-vibe`) |
| OpenCode | `opencode` | `curl -fsSL https://opencode.ai/v2/install \| bash` (OpenCode 2) | `npm install -g @opencode/cli` (removes the OpenCode 1 package `opencode-ai` first) |
| Copilot | `copilot` | `npm install -g @github/copilot` | same |
| Aider | `aider` | `curl -LsSf https://aider.chat/install.sh \| sh` | `irm https://aider.chat/install.ps1 \| iex` |

Manage CLIs lists about thirty more (Kiro, Cline, Cursor, Droid, Grok, Qwen,
OpenClaw, Auggie, Kilo Code, Continue, Junie, CodeBuddy, Goose, Pi, Plandex,
SWE-agent, mini-SWE-agent, Crush, Amp, Kimi Code, Qoder, Meta Muse Code), each
with its official installer. Where there is no one-line installer for your
system the panel links the vendor's install docs instead, with a **Re-check**
for a copy you installed yourself: several CLIs on Windows, **Kiro** on a Mac
(its installer writes into `/Applications`, which the install sandbox blocks)
and **Plandex** everywhere (its download site is gone). A copy you installed is
still found and can be opened. **SWE-agent** and **mini-SWE-agent** install
with `uv`, which is fetched when missing; SWE-agent is a clone of its
repository (needs `git`), and running the install again updates both. Detailed
guides: `claude-code`, `codex`, `gemini-cli`.

## Sign in

Open the agent's tab; on first start the CLI asks you to sign in (usually a
browser approval). If no browser opens, copy the sign-in link the CLI prints
into your browser. You sign in **once per CLI**: agents run in Tabtivity's own
per-project homes, and Tabtivity shares each CLI's login file across all of
them, so every other project's tab of that CLI is signed in too. If this
computer already holds a login for the CLI, Settings → Agent sandbox → **Agent
logins** → *Import from this computer* copies just that file into Tabtivity
(never config, skills or MCP entries). A fresh install asks you first: the
first-run intro's **Already on this computer** page lists the logins it found,
and copies only the ones you leave ticked when you press *Import the ticked
ones*. *Don't import* copies nothing; either answer is final, and the Settings
button stays. An install updated from a version without per-project homes
imports them once without asking, since its agents were signed in before.
**Sign out** there forgets it everywhere. A CLI that keeps its login in the system keyring or a database
(Kiro, Kilo, OpenClaw, Copilot), or in a file it also reads as settings or
environment (Mistral Vibe's `.env`, Aider, mini-swe-agent, Cline), signs in
once per project instead — an agent in one project must not be able to plant
settings that run in another. To use one Vibe, Aider or mini-swe-agent key
everywhere, put that `.env` file into the global agent config (below).
Earlier versions shared those four files; if one reached the Host session's
home that way, the first start of this version renames it beside itself to
`<name>.pre-scope` (for example `.vibe/.env.pre-scope`) — nothing is deleted.
Sign in again in the Host session, or copy your settings back from that file.
Copilot's case is described under the sandbox below.

**Antigravity** (`agy` 1.5.28 or later) has its own login command: the
Sign in button (the first-run intro's Agents page, the root console, the phone's
＋ → Sign in to an agent) opens a tab running `agy login --no-browser`. It prints
Google's link and asks for the authorization code, or the whole address the page
ends on; paste either into the tab (on the phone the sign-in sheet reads the
link and types it for you), and the tab ends once you are signed in. An older
`agy` is started plain and asks in its own window, as before. Whether a stored
Antigravity login still works is asked of the CLI itself (`agy login --status`,
cached for a few minutes and again when a sign-in tab ends): an expired or
revoked login reads **Signed out** in Manage CLIs and the CLIs view, and any
other answer (or no connection to check with) leaves what the stored file says.

**API keys instead of a subscription.** If you pay per token, Settings → Agent
sandbox → **API keys** keeps one key per provider (Anthropic, Google Gemini,
OpenAI) in your system keyring (on a hosted server: your sealed server store), and a
**runs on** choice per CLI (Claude, Gemini, Codex, OpenCode) — **its own login**, **my API key**
or, on a server whose administrator offers you one, **the administrator's API
key** — decides what that CLI's new local tabs use, one at a time. Every CLI
starts on its own login — a key moves that CLI's billing off your
subscription. The agent never gets the key itself: Tabtivity
holds it and gives each tab its own token, which works only through Tabtivity on
this computer and ends with the tab; the CLI talks to the provider through
Tabtivity (an administrator's key goes the same way). Claude uses it at once,
without its "custom API key" question.
Gemini uses it only after you pick "Use Gemini API key" in its `/auth`, once per
project. Claude tabs on a key run without Remote Control. Remote and
local-model tabs never get a key, nor does a CLI you type into a shell tab, and
a key or base URL you exported yourself wins; a project container's agent tab
of a CLI on a key does not start (no key goes into a container). Changing what a
CLI runs on reaches new tabs only; removing a key stops running tabs at their next request. A tab
that outlives a Tabtivity crash in tmux loses its token — restart the CLI in it.

**Login and API key side by side.** Once a key with its monthly limit is
saved, the tab bar's **+** menu gets an **API key** section with
"Claude (API)" (and Gemini, Codex or OpenCode when their key is saved): that row opens a
tab on the key, while the plain **Claude** row in Agents always opens one on
Claude's own login (your subscription) — so a Max-plan tab and an API tab can
run next to each other. The pick stays with the tab across a restart and a
resume. **runs on** then only decides for tabs opened without the menu: from
the phone, by a scheduled agent, from the mail/calendar dock. A row whose
budget is spent is greyed out.
Saving a key asks the provider about it first: a key it refuses — or a
Claude subscription token (`sk-ant-oat…`) in place of a Console API key
(`sk-ant-api…`) — is not saved; offline, the key is saved untested. If a tab
reports "… rejected the API key saved in Tabtivity", fix or remove it there —
signing in again does not help while the key is in use. An Anthropic key that
is not tied to one workspace has to name one on every request: saving it lists
its workspaces and uses the only one, or asks you to pick (or to paste the
`wrkspc_…` ID from the Console's Workspaces page); the row then shows it. A
tab that reports such a key "is not scoped to a workspace" ran on a key saved
before that — remove it and save it again. OpenCode (1.x and 2) on a key uses
every provider with a saved key — Anthropic, Gemini, OpenAI — through Tabtivity,
also when `opencode auth login` stored a key or a Claude login of its own; pick
one of their models in `/models`, while a provider without a saved key stays on
OpenCode's own login and the local models stay listed. A provider your own
`OPENCODE_CONFIG_CONTENT` already points somewhere keeps that. Mistral Vibe is
not offered: nothing points it at Tabtivity's proxy (use Vibe's own `.env`,
which is per project).

**Monthly limit.** Every key needs a monthly limit in **billed tokens**, typed
in millions (5 is proposed); Save stays greyed out without one. Input, cache
writes and output count in full, cache reads at a tenth — the same unit a
server's administrator budgets in. Tabtivity reads what each answer used from the
provider's own usage report and shows per provider how many billed tokens this
month has used of the limit, an **≈ $** estimate beside it, and when the count
starts again (the first day of the next month, UTC). Once the limit is reached,
new requests are refused — Claude shows "Tabtivity monthly API budget for Anthropic
reached", Gemini a "resource exhausted" error with the same text — until the
next month or until you raise the limit with **Set limit** (it takes effect at
once, no restart). A request that is still running counts with the most it
could use (its whole output cap) until it ends, so a new request that could
take the month past the limit is refused too — near the limit, wait for the
running turns or raise it. Token counting and model lists are never refused.
The shared-logins row (and the phone's sign-in list) then says **API budget
reached**. A key saved before limits were in tokens shows "no monthly limit",
names the dollar limit it had, and is refused until you set a token limit. The
dollar figure is only an **estimate**: the price table inside Tabtivity is dated
(Manage CLIs shows the date), a model it does not know is estimated at that
provider's most expensive rate and listed under the provider, and Gemini's
Google Search grounding costs money that billed tokens do not count.
A turn that ends before the provider reports its final count — you cancel it,
or the connection drops — is counted generously (by how long it ran, up to its
output cap), since the provider bills what it generated. Not counted: anything
used outside Tabtivity with the same key. So also **set a spending limit with the provider**
(Anthropic Console → Limits, Google AI Studio / Cloud billing budgets): it is
the one that holds whatever happens on this computer. The record is kept in
`agent-api-usage.json` in Tabtivity's state folder (no key in it); if it ever
cannot be read it is set aside, this month's count restarts from zero and the
API keys section says so.

**Custom endpoint (OpenCode).** Under the provider rows, **Custom endpoints**
takes an OpenAI-compatible API of your own, such as an institute's: press
**Add endpoint**, type a name, the base URL (for example
`https://llm.example.org/v1`; plain `http://` only to this computer), the
endpoint's API key and a monthly limit, and Save. Tabtivity checks the key
against the endpoint's model list first and refuses one it rejects. Up to
eight endpoints fit. OpenCode lists each endpoint as a provider under the name
you gave, so pick its models in `/model`, in new OpenCode tabs; no other CLI
uses it. The key stays in your system keyring and never reaches the agent:
an OpenCode tab gets a token of its own that works only through Tabtivity,
the same as for the other keys. The limit counts billed tokens exactly like the
others (new requests are refused once it is reached; **Set limit** raises it),
but a custom endpoint has no price table, so its row says **no price** instead
of a dollar estimate. If the row warns that the endpoint answered with no model
list, check the base URL (a missing `/v1` looks the same) and press **Refresh
models**, which also picks up models the endpoint added later. **Remove** asks
first, then deletes the key, the endpoint and its limit; running tabs on it
stop at their next request.

## Open an agent tab

- In a project: `+` on the tab bar → **Agents & CLIs** → the agent. The tab
  starts in the project folder.
- The compact list shows Claude, Codex and Gemini by default, and a CLI you
  install joins it by itself; change it with the "+ tab" chips in the Models &
  agents menu. **More agents & CLIs…** lists every installed agent.
- The first-run **How to start** wizard asks **Your agents**: the CLIs you tick
  there become those quick picks, and the first one the default agent when you
  have not chosen one. A list or default you set yourself is kept: a tick only
  adds its CLI to the list, an untick only removes it.
- The **Default** chip picks the agent Tabtivity uses when it must choose one
  itself (e.g. filling scaffold files). The first-run **How to start** wizard's
  Agent CLIs page sets it too: choosing an installed CLI there, installing one
  or re-checking one that is now installed saves it as the default; only
  looking at an uninstalled one changes nothing.
- Root console: agents are off there until you turn on their **Root** chip.
- In a project with linked git worktrees, a new agent starts in the worktree
  selected in the Git view (none selected: the project folder), and its tab
  is named after the branch.
- To move a running agent to another worktree, click the **⎇ branch** chip in
  its Chat view's facts row and pick the project folder or a worktree. The
  agent's CLI restarts there. Claude, Codex, Mistral Vibe, OpenCode, Gemini,
  Qwen, Cursor and Droid carry on with the same conversation. Antigravity,
  Copilot and Grok start a new one, and the list says so before you pick. The
  tab stays in the new folder after a restart. Local projects only, and not
  while the agent is working or asking a question. The phone's chat has the
  same chip (with desktop Tabtivity open).
- Choose where a tab runs (this computer, the project's host or a worker) from
  its tab's location chip on a remote project; see `remote-projects`.

## Cloud sessions

Some vendors run an agent in their own cloud, on the project's repository
instead of the project folder. The `+` menu's **Cloud session** group offers
what each installed CLI supports:

- **Claude**: *new cloud session…* (you type the task first, up to 4000
  characters) and *open a cloud session* (pulls one into the terminal with
  `--teleport`).
- **Codex**: *open a cloud session* (`codex cloud`, which lists and starts
  tasks).
- **Kiro** and **Mistral Vibe**: *new cloud session* (Vibe asks for the task).
- **GitHub Copilot**: *open a cloud session* (attaches with `--connect`).

A cloud tab is labelled "(cloud)" and is not restored after a restart — the
session lives on with the vendor; open it again from the same menu. Closing
one does not add it to **Recently closed**. The phone's ＋ offers the same
group, also while no Tabtivity window is open (with **Keep running when
Tabtivity is closed** on). A task may not start with `-`, which the CLI would
read as an option. The vendor's cloud needs a plan that includes it.

## Talk to an agent as a chat

When you scroll up in desktop Chat, click **Jump to latest** near the bottom
of the conversation to return to the newest messages and follow new replies.

Claude, Codex, OpenCode, Antigravity, Copilot, Meta Muse Code and Cursor tabs can be
used as a chat instead of the terminal — the same chat view the phone's Focus uses. The prompt row above
the terminal ends in a view strip: one **Chat ⇄ Terminal** switch (the view you are on is the brighter word;
click the switch to flip to the other), then **Data** and **Diffs**. Click **Chat**:
your prompts show on the right, the agent's answers on the left as
formatted text, and slash commands as thin rules (a picture from the inbox
named in a command, such as `/design`, shows under its rule). Type into the box at the
bottom and press Enter to send (Shift+Enter for a new line); a prompt sent
while the agent works waits in its queue as a typed one would. When the
agent asks something — a permission prompt ("Do you want to make this
edit?") or a question with choices — the choices show as buttons under the
chat; click one to answer. While the agent works, a **working** row shows
how long it has been busy, and its **Stop** button interrupts it (in a Cursor
tab that is Ctrl+C, the one key Cursor stops a turn on). Hover the row (or,
with the chat in the side panel, the working line over the box) for more: the full model name, the effort, when the turn started, its time and
tokens so far, shells running in the background, subagents at work and
prompts waiting. Press Esc in
that box, or click **Terminal**, to go back. The terminal keeps running
underneath, so nothing is lost by switching. The chat is optional: tabs
open on their terminal until you pick Chat. The choice is kept per agent
and remembered: picking Chat (or Terminal) in a Claude tab switches every
open Claude tab, and new Claude tabs open the same way, while each other
agent's tabs keep their own choice. Agents without a chat view keep their
terminal: the chat is offered only for the CLIs above, whose screens and
stores have been checked; Gemini and the other CLIs stay terminal-only, on
the phone too. On a remote project's host the chat is offered for Claude, Codex,
Antigravity, Muse, Copilot and OpenCode (not Cursor). A local-model tab has a
Chat when OpenCode or Claude Code drives it.

**Chat top bar and answers.**
- **Resume** (Claude, Codex, OpenCode, Copilot, Antigravity, Muse and Cursor
  tabs on this computer) lists the folder's earlier chats of that CLI, newest
  first, each by its first and last prompt, with a filter. Click one to read it
  read-only in the Chat; **Resume** (Ctrl+Enter) puts the tab on it, once the
  agent is not working. Typing `/resume` in the Chat's box opens the same list,
  narrowed by the words after it.
- **Schedule** opens the tab's scheduled prompts; a count shows how many are
  enabled (see `scheduled-prompts`).
- Right-click selected text in the chat for **Copy**, **Add to draft** or
  **Quote in reply** (the text, quoted, in your box). Code blocks have a
  **Copy** button. A chat answer's `$…$` math is typeset. File and web links
  in answers look like links; a file opens in the **Data** view, a web link
  shows its exact address and asks first.
- Each of your prompts says where it was sent from (this desktop or a named
  phone), and a finished turn ends in a **Finished · took …** line. A
  slash command shows as a thin rule marked **Session** (it applies to the
  prompts after it) or **Once**.
- For Claude, Codex, Copilot, Gemini, Antigravity, Muse, Cursor, a local-model
  OpenCode tab and a Tabby chat on OpenCode, the turn's tool calls, the words between them and the reasoning
  the CLI writes out sit in one **work block** with time, calls, files
  edited and failures; each call has a verb, its subject and result. Each kind
  of call has its own colour (reads plum, commands blue, searches teal, edits
  orange, fetches green), a file's name stands out from its folders, calls of
  20 seconds or more show their time in bold, and the agent's own words sit on
  a tinted band. Click
  (or tap) a row to open its detail: the reasoning that led to it, a
  command's output, a search's hits or the error. Click (or tap) the red
  **N failed** in the header to see only the failed calls with their
  errors, or **N edited** to see only the edits; **Show all** brings
  back the rest, and pressing the same count again folds the block. Edits have a **Diff**
  button. A Claude or Codex command's output is cut to its last lines; on
  the desktop, **Show full output** under it reads the whole output (up to
  the last 512 KB) from the conversation, and **Show less** goes back.
  Pictures and PDFs the agent shows you while it works stay visible under
  the block, also while it is folded. When a background job wakes Claude or
  Codex after it has answered, that answer stays in the chat and the new work
  gets a block of its own.
- A prompt still queued behind a busy turn shows **Send now** (Claude sends
  it into the turn with its own Ctrl+X Ctrl+S, so a running command moves to
  the background; Codex takes it in at its next step; OpenCode stops the turn)
  and **Cancel and edit** (takes it back into the box); ↑ in the empty box
  does the latter too. Text you send while the agent asks a question waits
  under the question and goes in once you answer it. The terminal is read
  again right before your words are typed in: if a dialog is up there (a
  settings form, for example), nothing is typed and your text stays in the
  box. For Claude and OpenCode, a prompt sent to an idle agent is checked
  afterwards. If it is still sitting in the agent's own box, Enter is pressed
  again. If it never arrived, it comes back to the Chat's box with a note, so
  you can send it again.
- Subagents: while Claude or OpenCode subagents work, pills under the chat
  (**Main**, each subagent, **+N**, **N done**) switch the Chat between the
  main conversation and one subagent's. In a Claude subagent's view the box
  messages that subagent. An OpenCode subagent has a **Stop** button, and
  **Stop all** stops every one at work.
- A permission dialog names what it waits on ("Waiting for approval to run
  …", "to change …"). The free-text answer to a question takes pasted
  pictures and files like the main box does.
- Claude Code 2.1.339 and later holds a permission prompt or a question while
  the terminal's input box has unsent text ("Send or clear your message to
  answer"). The card still shows it, with a note: answering from the Chat or the
  phone first stashes that text with Ctrl+S, and Claude puts it back in the box
  afterwards.

**The row above the box.** Chips show the model, permission mode, reasoning
effort and, in a git worktree, its name. Click the model or effort chip to
change it from a list the CLI prints itself (OpenCode and Codex lists have a
search field); a pick changes this session, and the list's **Default for new
tabs** part changes what new sessions of the CLI start on. Copilot's list
scrolls, so the chip reads all of it first ("Reading the rest of the list…");
a pick there applies to this session only (Copilot's `/config model` sets the
default), and a model under **Unavailable models** cannot be picked. Models
Antigravity greys out because your plan lacks them are greyed here too. **Status**
(Claude and Codex) opens the session's /status meters. A remaining-percent chip
says how much context is left; in a Claude tab, click it for /context, what
fills the window (it reads **Context** until a figure is known). Limit chips
show the 5-hour, weekly and, for Claude, Fable weekly allowance with the time
to the reset; click one to switch between percent and bar. Codex tabs show the
account's 5-hour and weekly limits too.

**Marks beside the scrollbar.** The strip at the Chat's right edge marks where
things happened in the conversation: a full-width mark for each of your
prompts, short coloured ones for files created, changed, read, mentioned,
attached or sent, and for links. Point at a mark to see what it stands for;
click it to list what is there and jump to the message.

**What's next.** With a local model loaded for the **Suggestions** role (see
`local-models`), the Chat's box (and the navigation prompt box) offers a dimmed
one-line next prompt after each turn, labelled with its source ("Suggested by
the local model …"); Tab or → takes it, like Claude's own suggestion.

**Cache cold.** The provider keeps a conversation's prompt cache only for a
while after each answer: Claude for 1 hour on a subscription (5 minutes on an
API key), Codex for 30 minutes. A Claude or Codex tab left idle longer shows
a **Cache cold** chip in its Chat view's facts row with the conversation's
size: your next message writes all of it to the cache again, which costs more
than a warm turn. To start over instead, type `/clear` (Claude) or `/new`
(Codex). The chip goes away once you send the next message. A resumed Claude
conversation shows Claude's own estimate in dollars instead.

**Diffs** shows what the conversation changed, newest first, with the changed
files in a column on the right as in Data (**Created**, **Changed**): pick one
to see only its changes, **All files** for every one. For Claude
that includes files a shell command changed (a `sed` or a script, not only its
edit tool); those cards say so, because Claude records them by comparing the
folder before and after the command, so an edit another program made in the
meantime can show up in them too. When one command changes many files, Claude
keeps the lines of only the first few: the others get a card without a diff,
and **±** opens the file's diff in the diff viewer. Click the **+**
in the gutter of a diff line (Shift+click another line of the same hunk for a
range) to write the agent a note; **Add to draft** in the header puts all your
notes, each with the lines it is about, into the text box under Diffs for you
to read, edit and send. Nothing is sent for you. The chat's text box stays
under Diffs and Data as one line, holding the same draft as in Chat; click it
and it opens with its chips, and a line over it says when the agent is working
(with Stop) or asks a question (**Answer in Chat**). With the experimental per-turn
checkpoints on, you can also put the files back to before one of your prompts
(see `checkpoints`).

Beside Chat and Terminal, **Data** lists the files the conversation names
(files its answers mention, pictures and PDFs it shows, files your phone
sent) in a column on the right, in the same groups as the Chat's overview
(**Created**, **Changed**, **Read**, **Mentioned**; each folds from its
heading, and an edited file's +/− counts open Diffs at it), newest first
within a group, and shows the one you pick in its viewer. Clicking a
file in the chat opens it there instead of in a new tab. To open it as a tab
anyway, click ↗ above the viewer, or Ctrl+click the file.

Web links the conversation names (the ones you can click in the chat, including
ones you pasted) are listed under the files, with the address's host and path,
who wrote it and when. Clicking one asks first, naming the exact address, and
only opens your browser once you confirm; Tabtivity never loads the page itself.

Data also lists **Shell commands** the conversation ran, grouped by program and
by kind (files opened, searches, scripts and tools run, files changed, git,
other), with a search box; pick one to read it whole, copy it, or open a file
it named. A file no viewer shows (a `.blend` or a `.docx`, say) offers **Open with its
app…** and **Show in folder**. The previous / next arrows above the viewer
step through the list's files, wrapping from the last back to the first. Drag a file row or link onto a tab bar or pane
to open it, or out of the window to copy it into another app. When you follow
an agent's file link to a tab of its own, that tab has a **Back to <agent>**
button; it returns to the agent and closes the file tab if the link opened it
(Shift+click keeps it open).

**Picture previews on hover.** In Terminal and in Chat, resting the pointer on
the path of a picture file shows the picture small in the hint above it: a
picture your phone sent (its `@.tabtivity/inbox/…` reference), a plot the
agent saved, or one it sent you. Pictures up to 24 MB in a local folder show;
a remote host's files do not. A path written with a leading `@` (`@src/a.ts`)
is a link too.

**Chat in the side panel.** With a view other than Chat showing, the switch
beside the view strip puts the agent's conversation in the side panel
(**Conversation in the side panel**; its **‹ Chat** button returns), so you can read
the answer beside the diff, file or terminal. The setting is remembered.

**Prompts** (beside Resume) lists the prompts you sent in the tab. At its
bottom, **Export session…** saves the whole conversation (your prompts, the
agent's answers and plans, its subagents) as a Markdown file, **Export as
chat…** saves it as a web page that looks like the Chat (bubbles, dates and
times; it opens in any browser and prints to PDF), and **Export my
prompts…** saves only your prompts, oldest first. You pick where in a save
dialog. An agent without a chat view offers only **Export my prompts…**,
from the prompts the panel lists. A very long session is exported from its
last 1000 entries, and the file says so.

## Switch all AI off

The power button (⏻) in the side panel header switches all of Tabtivity's AI
off, everywhere: desktop, popout windows and the phone. A second click turns
it back on. The choice survives a restart.

While AI is off:

- Agents that are already running keep running. They just get no new input:
  what you type into an agent tab (or send from the phone) is dropped, and
  the tab says so. Ctrl+C, Esc and the arrow keys still reach the agent, so
  you can always stop it.
- A new or restored agent tab, or a Tabby chat, does not start. It waits with
  a note and starts by itself once AI is on again.
- Scheduled prompts, auto-continue and the morning warm-up do not fire. One
  that falls due goes in once AI is back on if that is soon enough (a
  scheduled prompt within the hour); later than that, it counts as missed.
- Editor autocomplete (Ollama, Copilot), mail AI and loading a local model
  are paused.
- Typing an agent CLI's name into a shell tab prints that AI is off.

## Resume after a restart

Claude, Codex, Mistral, OpenCode and Copilot tabs reopen their exact
conversation (an OpenCode tab that never got a prompt starts fresh). A Mistral
tab on Vibe 3.2.3 or newer owns its conversation from the first launch, so one
closed before its first prompt reopens empty and never in another tab's chat;
an older Vibe, or a tab from before that, continues the project's latest.
Antigravity, Meta Muse Code and Cursor tabs reopen their own conversation once
they have taken a prompt; before that they start fresh. Gemini, Qwen, Grok
and Droid continue the project's most recent conversation. Others start fresh.

## What Antigravity's status line adds

On Antigravity 1.5.29 or newer, Tabtivity registers a silent status-line command
in the tab's own agent home (never in your `~/.gemini`). It draws nothing, so
the footer stays as Antigravity shows it, and a status line you set yourself is
left alone. From it the facts rows show the context left, the tab takes the
conversation's generated title as its name (see `tabs-and-panels`), and a tool
waiting on your approval turns the tab's state to a question until you answer;
an approval you refuse or cancel with Esc ends the turn as finished.

## Continue in a new session

A long conversation gets expensive: every prompt sends the whole context
again, tool output included. Right-click an agent tab → **Continue in a new
session…** opens a new tab that picks the work up in a fresh session. It starts
with the same CLI ("(new session)"); you can pick another installed CLI instead.
The new tab reads a file with the first request, the newest prompts and
answers, the agent's notes and `git status`, without tool output, so it starts
with a much smaller context. The original tab stays open. When a CLI shows a
usage-limit notice, the same dialog opens with only the other CLIs.

To go on from an earlier point, click the **→** beside a message's time in the
desktop Chat (**Continue in a new chat from here**). It is on every prompt and
answer. The new tab gets the conversation up to that message and nothing after
it. After an answer, the new agent says where things stand and waits for you;
after a prompt of yours, it works on that prompt. Files are not changed back:
the project stays as it is now. The **→** is there for agent tabs of local
projects, not for local-model tabs or the phone's Chat.

While the original session's prompt cache is still warm (Claude and Codex; it
lasts up to an hour after the last answer), the dialog offers **Ask for a
summary first**. The original session is sent one prompt asking it to
summarize its own work. That costs about two of its turns, and the summary goes
into the file beside the chat. Once the cache has expired, the summary is not
offered, because it would re-read the whole conversation at full price.

## Edit an earlier message

In the desktop Chat, click the pencil beside a sent prompt's time; on the phone,
tap the prompt and pick **Edit**. Its words go into the composer. Nothing happens
in the agent until you send: then the agent goes back to before that prompt and
answers your edited words. The later turns leave the conversation. **Files are
not changed back**: what the agent wrote since stays in the project. Cancel
brings back what you were typing.

This uses the CLI's own way back, so it works while the agent is idle and only
for CLIs that have one: Claude Code, Codex, OpenCode, Copilot, Antigravity,
Cursor and Muse. If the agent does not list the message any more, nothing is
sent and your words stay in the composer. Pictures of the old message are not
sent again unless its text names them. Some limits:

- **Claude Code**: not for a message from before a `/compact`.
- **OpenCode**: only in its full screen, not in `mini`.
- **Antigravity**: not in its full-screen mode. Editing the first message starts
  a new conversation; the old one stays whole.
- **Codex**: not for a message you sent into a running turn, nor for threads
  begun in an old Codex version, nor for an agent on a remote host.
- **Muse**: after an edit in a resumed session, later messages may be blocked.

## Permission modes

Plan mode, auto-accept, sandbox or approval policies are set inside each
agent's own CLI. Tabtivity adds no mode flag and has no mode toggle.

Codex takes `/permissions` while it works, but applies the choice from its next
turn on: the turn already running keeps asking as before, and the Chat says so.
To switch at once, stop the turn and send "continue". The choice belongs to that
conversation; a new one starts on Codex's default again. To have Codex review
approvals itself in every new tab, turn on **auto-review approvals** on its card
in Manage CLIs (under *More* → *Options*).
Until you do, Codex asks you: Codex 0.180 and newer would otherwise review by
itself in a signed-in session, so Tabtivity names you as the reviewer in each
agent home that names none. A reviewer you set in the global agent config, or
that a project's own Codex config names, is kept. On a remote host Codex uses
its own config there.

## The agent sandbox and agent homes

Every local agent tab runs inside a filesystem sandbox (bubblewrap on Linux,
Seatbelt on macOS): the project is writable, your own home folder (SSH keys,
other credentials, other projects) is hidden, and the agent's `$HOME` is a
home Tabtivity keeps for that project, box or the root console under its state
directory. Each of those homes holds the agent's own config, transcripts and
session stores. Deleting a project deletes its agent home. On Windows the
agent homes share one npm download cache, so a package several projects use is
kept once; on Linux and macOS each home keeps its own, so that one project's
agent cannot change what another installs.

What you want in every project — your `CLAUDE.md`, `AGENTS.md` or
`GEMINI.md`, skills, slash commands, hook scripts (an RTK hook, a status
line), MCP servers — goes in the **global agent config**: Settings → Agent
sandbox → Global agent config. *Import from this computer* copies it from your
own `~/.claude`, `~/.codex` and `~/.gemini` (never logins, history or folder
trust). A fresh install offers this on the intro's **Already on this
computer** page, next to the logins, and copies nothing until you say so;
*Open folder* lets you edit it. Every agent tab gets a fresh copy
when it starts, merged into the settings files the CLI writes itself, so a
model you picked in one project stays picked there. Agents cannot change
the global config; what an agent changes in its own project's home stays in
that project and is reset where it overlaps the global config. Two switches on
a CLI's card in Manage CLIs (under *More* → *Options*) each edit one key of it:
Codex's **auto-review approvals**, and OpenCode's **keep prompt caches warm**
(OpenCode 2.3+). With the second on, OpenCode sends small keep-alive requests
for up to 30 minutes after your last message, just before the model's prompt
cache would expire, so a turn after a pause reads the conversation from cache
instead of writing it again. Each keep-alive is a real, billed request, so it
pays off when you come back within the half hour. There is no off switch; if `bwrap` is missing the agent does
not start, and Tabtivity offers `sudo apt install bubblewrap` in a terminal tab.

Typing a CLI's name (`claude`, `cursor-agent`, …) into a shell tab runs it in
the same sandbox as an agent tab of that project. Running the binary by its
absolute path is your own shell, your real home, and none of Tabtivity's logins.

For work that is not a project's — repairing the browser, the printer, this
machine — the root console's `+` menu has a **Host session** group: the agent
runs outside the sandbox, with your full rights (`sudo` works), in Tabtivity's own `host`
home, sharing the logins. Its tab carries a red HOST badge, it is never
started from the phone, and after a restart it comes back paused until you
press *Resume without sandbox*.

Windows has no agent sandbox: an agent there runs with your full rights — other
projects, saved passwords, SSH keys, your browser profile. Tabtivity says so
before the first agent tab starts and asks you to accept that once; declining
starts nothing. For a real boundary on Windows, open the project in a
container.

A Claude tab on Windows does refuse work outside its project. Before each step
Tabtivity checks the files and folders it names: the project's own folder, the
other projects of its box, the agent's home and the temp folder are allowed;
programs and toolchains may be read and run. Anything else is refused, in every
permission mode, and Claude tells you which path it was. To work there, open a
tab in that project or put both projects in one box. This catches an agent that
wanders off, not one that hides: a program it starts can still reach your other
files. The other agent CLIs have no such check; Codex brings a Windows sandbox
of its own. A tab that was already open gets the check after a restart.

The sandbox hides the system keyring (on a Mac, an agent's home has no login
keychain), so Copilot can't store its login there.
Tabtivity does it instead: run `/login` once in any sandboxed Copilot tab, and
every sandboxed Copilot tab started after that is signed in. Tabtivity keeps the
sign-in in its own keyring entry, never as plain text. Settings → Agent
sandbox shows the account and has **Sign out**, which you need before
switching to a different account. The same rule holds for every shared
login: a tab that signs in as a different account than the one Tabtivity holds
is not adopted until you sign out first.

## Custom agents and skills

- `+` → **Add agent…** registers any command as a custom agent.
- **Skills library…** (in the Cockpit window's Agents view, or the
  `+` menu) installs reusable
  Agent Skills into one project (`.claude/skills/`) or for every project on
  this machine (Tabtivity's own agent settings, copied into every agent tab's
  home when it starts — your own `~/.claude/skills/` is left alone).
