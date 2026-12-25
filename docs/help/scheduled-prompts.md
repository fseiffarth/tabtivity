---
id: scheduled-prompts
title: Agents view, prompt chart and scheduled prompts
keywords: [schedule, scheduled prompt, timer, later, daily, weekday, chain, after, follow-up, prompt chart, collected prompts, drafts, agents view, working, needs a decision, finished, continue, auto-continue, rate limit, usage limit, reset, warm-up, cron, schedule_prompt, agent scheduling]
related: [agent-clis, root-console, tabs-and-panels, mobile]
---

Tabtivity can show what every agent tab of a project is doing, keep prompts
for later, send them at a set time, chain them, and keep an agent going past
its rate limit.

## The Agents view

The file panel's **Agents** view lists the project's agent tabs: **Working**,
**Needs a decision**, **Finished** or **Idle**, when each last worked or
finished, its last prompt and the model it runs. **Sort** puts what needs
you first (or by last finished, or tab order); **Go to** shows the tab. The
same states colour the project pills and the tab bar, and reach the phone.

Under the two computed sorts the tabs sit in groups, **Needs you**, **Working**,
**Finished** and **Idle**, in that order, each group ordered by the sort; an
empty group is left out. A tab that waits on you is tinted and has an **Open**
button. With **Tab order** the list stays one list you can drag to reorder.

Claude and Codex report their state through hooks Tabtivity installs in their
agent homes; for other agents it is a best guess from their output.

## Collected prompts

**Collected prompts** in the Agents view keeps prompts for this project that
belong to no tab yet. Write one and **Add prompt**; later **Send now** to a
**Target tab**, or turn it into a schedule.

## The prompt chart

**Open prompt chart** opens the project's prompts in a tab of their own, on
one zoomable time axis: drafts, queued, scheduled and sent prompts. Drop a
card on a tab's lane to schedule it there, or onto the now band to send it.
Select several cards to move them together, tag and filter them, and link
them: an **After** link makes one prompt follow another.

Prompts linked **After** each other form a **sequence**: the chart shows its
steps and their state (done, running, next, waiting), and the inspector has
**Pause**, **Skip next step** and **Stop**. A step goes out when the one before
it has finished and its tab has stayed idle for five minutes; a step that fails
or is missed stops the sequence, and a step waiting on your answer holds the
next one back. Drop a whole sequence on the timeline to start it at that time.
A prompt placed where an agent's usage limit would be hit shows a warning with
**Move after reset**, and the chart marks each agent's reset time. A past card
shows its **Result** (running, needs answer, finished).

A prompt that came from a paired phone (sent from it, or written or scheduled
there) wears a 📱 chip with the phone's name, and a `device:` tag you can
filter by. Prompts from the desktop carry none.

## Schedule a prompt

On an agent tab, **Schedule prompt…** (in the tab's menu, the **Schedule**
button in the Chat's top bar, which shows a count of enabled schedules, or
**Schedules** in the Agents view) opens its schedules. **Add schedule**, type the **Prompt**,
and choose the **Recurrence**:

- **One time** — a local date and time, or **In …** some hours or minutes from
  now (when the tab's CLI has hit its usage limit, the delay is prefilled to
  land 10 minutes after the limit resets, and the dialog says so);
- **Daily** at a time;
- **Selected weekdays** at a time.

When a prompt is due, Tabtivity waits up to one hour for the agent to be idle,
then types it in. While text you typed into the agent's terminal sits there
unsent, the prompt waits, so your words are never wiped: send them (Enter) or
clear them (Ctrl-U) and it goes in. A markup answer waits the same way. A prompt
sent from the desktop Chat or the phone still replaces what is in the agent's
input. A prompt that could not be delivered in
that hour is marked **Missed**. Each tab holds one independent schedule; to
send more in order, link them **After** each other in the prompt chart. A
follow-up waits for the previous turn to finish, then for five quiet minutes.
The tab does not have to be on screen; a stopped tab is woken for its prompt. If
waking it brings up a question from the agent (Claude asks how to resume a long
conversation), the prompt waits for your answer.

Schedules run while Tabtivity is open — or, with Tabtivity Mobile switched
on, from its background service while no window is open. A tab that cannot
be resumed loses its schedules when it closes.

## Keep an agent going past its rate limit

**Continue** on an agent in the Agents view keeps it going across its usage
limits, and sends one "continue" at an idle moment, like a scheduled prompt.
A stopped tab is woken for it (see `settings-and-appearance`, stopping idle
agent tabs). Claude: once a turn ends on a usage limit, it sends one two
minutes after that limit lifts, unless Claude's own auto-resume or you got
there first. Other CLIs: it reads the agent's usage panel, or a usage-limit
notice on the tab's screen, and sends a minute after the next window resets,
then arms the next one; Antigravity goes by the notice only. An agent that publishes neither a usage panel nor a
limit notice has nothing to arm from. The row says why a continue is waiting
(its terminal is not open, it still reads as working, it waits on a question).

## Scheduled warm-up

**Settings → Agents → Manage CLIs → Scheduled warm-up** (under Advanced) sends
a short message to chosen agent CLIs in the background at set times — for
example so a subscription's usage window starts before your work day. Only
CLIs with a non-interactive mode can be warmed up, and only while a Tabtivity
window is open. When Codex has no login, its warm-up ends at once and the
agent's row says **Not signed in** with a **Sign in** button that opens its
sign-in tab. A fixed time still tries at its next slot; "as soon as the window
resets" looks again once a login is stored (or a later warm-up starts).

## Letting an agent schedule its own prompts

Off by default: **Let project agents propose scheduled prompts (MCP)** in
**Settings → Agents → Manage CLIs** (under Advanced). Local Claude, Codex and
tool-capable Local Model tabs then get three tools — `schedule_prompt`,
`list_my_schedules`, `cancel_schedule` — to schedule prompts for themselves.

Per project, on the pill menu (**Agent scheduling**): **Off**, **Propose for
approval** (the default: the schedule appears as "Proposed by agent" with
**Approve** / **Dismiss**) or **Apply one-time prompts immediately**.
Recurring prompts always wait for your approval. Limits: four pending
proposals per tab, one recurring, at least five minutes ahead, twelve
requests an hour and six deliveries a day. An agent cannot schedule slash
commands or shell escapes (`/`, `!` …), nor cancel a schedule you made.
Unapproved proposals expire after seven days. Remote, VM and container tabs
don't get the tools.
