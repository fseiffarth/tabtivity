//! The walk over a transcript's lines that turns records into entries, with the
//! calls, shells and questions still open at its end.

use super::*;

/// The turns in `lines`, in order. Each answer record is an entry of its own:
/// Claude writes each message of a turn as a record, with the tool calls it
/// made in between, and the phone shows them as separate bubbles — joined
/// into one they ran together ("Let me check…" glued to the final answer).
/// Beside them, each Claude `Agent` call's entry index and call id, for the
/// caller to match to its subagent, and the shells it has started.
pub(super) fn parse_entries(
    lines: &[&str],
    kind: TranscriptKind,
    sidechain: bool,
    codex_history: Option<(&Path, &str)>,
    steps: bool,
) -> (Vec<TranscriptEntry>, Vec<(usize, String)>, ShellCalls) {
    // Branches Claude left: nothing on them is in its conversation any more.
    let rewound = if kind == TranscriptKind::Claude && !sidechain { rewound::claude_rewound(lines) } else { Default::default() };
    let mut entries: Vec<TranscriptEntry> = Vec::new();
    let mut calls: Vec<(usize, String)> = Vec::new();
    // Shell calls since the last prompt, by call id: one an earlier turn
    // never got a result for (the CLI was killed mid-call) is not running.
    let mut shells: Vec<(String, RunningShell)> = Vec::new();
    // The same for every other tool call, by call id (a subagent's file has
    // none: its calls are not this session's screen).
    let mut tools: Vec<(String, WaitingTool)> = Vec::new();
    // Every shell call read, for a background one's command; the calls sent
    // to the background, with their output files; and those a notification
    // has since ended.
    let mut commands: std::collections::HashMap<String, RunningShell> = std::collections::HashMap::new();
    let mut backgrounded: Vec<(String, String)> = Vec::new();
    let mut ended = std::collections::HashSet::new();
    // Every shell call in order, for the Data tab's list.
    let mut ran: Vec<RunningShell> = Vec::new();
    // The tool calls that have their result: a spawn call without one is a
    // subagent still at work. A background spawn's result comes at once
    // (`async_launched`); what it does after is replayed in `agents`.
    let mut returned = std::collections::HashSet::new();
    let mut agents = BackgroundAgents::default();
    // The `Workflow` calls among `calls`, and the runs their results named.
    let mut workflows = std::collections::HashSet::new();
    let mut runs: std::collections::HashMap<String, WorkflowRun> = std::collections::HashMap::new();
    // Where the newest typed prompt's turn starts: a foreground spawn before
    // it that never got its result (the CLI was killed mid-call) is not at
    // work, as a shell from an earlier turn is not.
    let mut turn_start = 0;
    // Questions asked, by call id, until their result comes: the exchange is
    // one entry, placed where the result lands — the agent waits on it, so
    // nothing of its own comes in between.
    // A call still waiting at the end is the agent blocked on its own screen
    // (`blocking`): kept in ask order, dropped by the next typed prompt or an
    // interrupt notice (the CLI went on, or the call can never be answered).
    let mut asked: Vec<(String, Vec<AskedQuestion>, Option<String>)> = Vec::new();
    // Codex's async questions by call: their entry, written when asked, and
    // whether the turn they wait in is still going.
    let mut async_asks: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut async_open: Vec<String> = Vec::new();
    let mut unrecorded_turn = None;
    let history = std::cell::OnceCell::new();
    // With `steps`: each Claude or Copilot call's step entry, by call id,
    // until its result comes.
    let mut step_at: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for line in lines {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(mut value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if !rewound.is_empty() && value.get("uuid").and_then(Value::as_str).is_some_and(|uuid| rewound.contains(uuid)) {
            continue;
        }
        if sidechain {
            if let Some(record) = value.as_object_mut() {
                record.remove("isSidechain");
            }
        }
        if kind == TranscriptKind::Claude && steps {
            for (call, block) in steps::claude_results(&value) {
                if let Some(at) = step_at.remove(&call) {
                    steps::claude_result(&mut entries[at], block, &value);
                }
            }
        }
        if kind == TranscriptKind::Claude {
            for call in claude_tool_results(&value) {
                if let Some(pos) = asked.iter().position(|(asked_call, ..)| *asked_call == call) {
                    let (_, questions, at) = asked.remove(pos);
                    entries.extend(question_entry(questions, value.get("toolUseResult"), at));
                }
                tools.retain(|(tool_call, _)| *tool_call != call);
                returned.insert(call);
            }
            backgrounded.extend(claude_backgrounded(&value));
            ended.extend(claude_tasks_ended(line));
            agents.read(&value, line);
            runs.extend(claude_workflow_launch(&value));
        }
        if kind == TranscriptKind::Codex {
            if value["type"] == "event_msg" && value["payload"]["type"] == "task_started" {
                unrecorded_turn = value["payload"]["turn_id"].as_str().map(str::to_owned);
            }
            for (call, index, answer) in codex_async_replies(&value) {
                // One call may ask several; each is answered on its own.
                let mut answered = true;
                if let Some(entry) = async_asks.get(&call).and_then(|&at| entries.get_mut(at)) {
                    answer_async_question(entry, index, answer);
                    answered = entry.questions.iter().all(|question| question.answer.is_some());
                }
                if answered {
                    async_open.retain(|open| *open != call);
                }
            }
            if codex_turn_ended(&value) {
                async_open.clear();
            }
            if let Some((call, questions)) = codex_async_ask(&value) {
                let at = value.get("timestamp").and_then(Value::as_str).map(str::to_string);
                if let Some(entry) = transcript_entry("answer", &asked_text(&questions), at) {
                    async_asks.insert(call.clone(), entries.len());
                    async_open.push(call);
                    // Bounded like Claude's asks: the reply's `retain` above
                    // must not rescan an unbounded list per record.
                    if async_open.len() > MAX_WALK_ASKS {
                        async_open.remove(0);
                    }
                    entries.push(TranscriptEntry { questions, ..entry });
                }
            }
        }
        let records = match kind {
            TranscriptKind::Claude => claude_records(&value, sidechain),
            TranscriptKind::Codex => codex_entry(&value).map(|(role, raw)| Record::Turn(role, raw)).into_iter().collect(),
            TranscriptKind::Copilot => copilot_records(&value),
        };
        let at = value
            .get("timestamp")
            .and_then(Value::as_str)
            .map(str::to_string);
        let typed = matches!(value.get("type").and_then(Value::as_str), Some("user" | "user.message"));
        // A record's blocks come thinking, words, calls: the reasoning goes
        // before what the record says, its calls after.
        if steps && kind == TranscriptKind::Claude {
            entries.extend(steps::claude_thinking(&value, at.as_deref()));
        }
        if kind == TranscriptKind::Copilot {
            if let Some(call) = crate::services::copilot_session::finished_call(&value) {
                returned.insert(call.to_string());
            }
        }
        if kind == TranscriptKind::Copilot && steps {
            if let Some(at) = steps::copilot_finished(&value).and_then(|call| step_at.remove(&call)) {
                steps::copilot_result(&mut entries[at], &value);
            }
        }
        let said_from = entries.len();
        for record in records {
            match record {
                Record::Turn(role, raw) => {
                    if role == "prompt" {
                        unrecorded_turn = None;
                    }
                    // Codex takes an open async question out of its queue at any
                    // other prompt, one steered into the turn included.
                    if kind == TranscriptKind::Codex && role == "prompt" {
                        async_open.clear();
                    }
                    if typed && role == "prompt" {
                        shells.clear();
                        tools.clear();
                        asked.clear();
                        turn_start = entries.len();
                    }
                    if role == "interrupted" {
                        let turn = unrecorded_turn.take();
                        if let (Some(turn), Some((home, thread)), Some(ts)) = (turn, codex_history, value["payload"]["started_at"].as_i64()) {
                            if value["payload"]["turn_id"].as_str() == Some(&turn) {
                                let rows = history.get_or_init(|| codex_input_history(home, thread));
                                if let Some(Some(prompt)) = rows.as_ref().and_then(|rows| rows.get(&ts)) {
                                    let sent_at = chrono::DateTime::from_timestamp(ts, 0).map(|time| time.to_rfc3339());
                                    entries.extend(transcript_entry("prompt", prompt, sent_at));
                                }
                            }
                        }
                        asked.clear();
                        tools.clear();
                    }
                    let before = entries.len();
                    entries.extend(transcript_entry(role, &raw, at.clone()));
                    note_answer_model(&mut entries, before, &value, kind, sidechain);
                }
                Record::CommandArgs(raw) => {
                    // Only onto the bare command its warning just recorded
                    // (that prompt, then Claude's answer).
                    let Some(args) = clean_text(&raw) else { continue };
                    let len = entries.len();
                    if len >= 2 && entries[len - 1].kind == "answer" && entries[len - 1].text.starts_with("Unknown command: /") {
                        let prompt = &mut entries[len - 2];
                        if prompt.kind == "prompt" && prompt.text.starts_with('/') && !prompt.text.contains(char::is_whitespace) {
                            prompt.text = format!("{} {args}", prompt.text);
                            bound_entry(prompt, MAX_PROMPT_CHARS);
                        }
                    }
                }
                Record::CommandSetting { command, value } => {
                    // Only onto that command, recorded just before it.
                    if let Some(prompt) = entries.last_mut().filter(|entry| {
                        entry.kind == "prompt" && entry.text.split_whitespace().next() == Some(command)
                    }) {
                        prompt.setting = Some(value);
                    }
                }
                Record::Shell { call, mut shell } => {
                    shell.at = at.clone();
                    commands.insert(call.clone(), shell.clone());
                    ran.push(shell.clone());
                    // Bounded as the walk goes: a long session's file must
                    // not hold every command it ever ran in memory twice.
                    if ran.len() >= MAX_SHELLS_RUN * 2 {
                        ran.drain(..MAX_SHELLS_RUN);
                    }
                    shells.push((call, shell));
                }
                Record::Tool { call, mut tool } => {
                    if !sidechain {
                        tool.at = at.clone();
                        tools.retain(|(tool_call, _)| *tool_call != call);
                        tools.push((call, tool));
                        // The file is the agent's: a hostile tail of unique
                        // calls must not make every record rescan them all.
                        tools.drain(..tools.len().saturating_sub(MAX_WALK_TOOLS));
                    }
                }
                Record::Plan(raw) => {
                    let before = entries.len();
                    entries.extend(transcript_entry("answer", &raw, at.clone()).map(|entry| TranscriptEntry { plan: true, ..entry }));
                    note_answer_model(&mut entries, before, &value, kind, sidechain);
                }
                Record::Question { call, questions } => {
                    // A subagent's own file: its questions are not this
                    // session's screen.
                    if !sidechain {
                        asked.retain(|(asked_call, ..)| *asked_call != call);
                        asked.push((call, questions, at.clone()));
                        asked.drain(..asked.len().saturating_sub(MAX_WALK_ASKS));
                    }
                }
                Record::Workflow { call, title } => {
                    if let Some(mut entry) = agent_entry(&title, Some("workflow"), at.clone()) {
                        entry.workflow = true;
                        workflows.insert(call.clone());
                        calls.push((entries.len(), call));
                        entries.push(entry);
                    }
                }
                Record::Spawn { call, task, kind } => {
                    if let Some(mut entry) = agent_entry(&task, kind.as_deref(), at.clone()) {
                        // Where the session was when it spawned it; a
                        // worktree of its own replaces this once matched.
                        entry.cwd = value.get("cwd").and_then(Value::as_str).filter(|cwd| !cwd.is_empty()).map(str::to_string);
                        calls.push((entries.len(), call));
                        entries.push(entry);
                    }
                }
            }
        }
        steps::mark_ended(&mut entries, said_from, &value, kind);
        if steps {
            match kind {
                TranscriptKind::Claude => {
                    for (call, entry) in steps::claude_calls(&value, at.as_deref()) {
                        step_at.insert(call, entries.len());
                        entries.push(entry);
                    }
                }
                TranscriptKind::Codex => entries.extend(steps::codex_item(&value)),
                TranscriptKind::Copilot => {
                    if let Some((call, entry)) = steps::copilot_call(&value, at.as_deref()) {
                        step_at.insert(call, entries.len());
                        entries.push(entry);
                    }
                }
            }
        }
    }
    // A call with no result is at work in the turn going on; one an earlier
    // turn never got a result for (the CLI was killed mid-call) is not.
    for at in step_at.into_values() {
        entries[at].running = at >= turn_start;
    }
    for (index, call) in &calls {
        // A workflow's handle is its run's, known from the launch result.
        if let Some(run) = workflows.contains(call).then(|| runs.get(call)).flatten() {
            let entry = &mut entries[*index];
            entry.subagent = Some(subagent_token(&run.run));
            let titled = agent_entry(run.summary.as_deref().unwrap_or(&entry.text), run.name.as_deref().or(entry.role.as_deref()), None);
            if let Some(titled) = titled {
                (entry.text, entry.cut, entry.role) = (titled.text, titled.cut, titled.role);
            }
        }
        let background = agents.at_work.get(call).copied();
        let finished = background.map_or_else(|| returned.contains(call), |at_work| !at_work);
        entries[*index].running = !finished && (background.is_some() || *index >= turn_start);
        entries[*index].finished = finished;
        entries[*index].background = background.is_some();
    }
    for call in &async_open {
        if let Some(entry) = async_asks.get(call).and_then(|&at| entries.get_mut(at)) {
            entry.asking = true;
        }
    }
    for (_, questions, at) in asked {
        entries.extend(waiting_question_entry(questions, at));
    }
    let mut tools: Vec<WaitingTool> = tools.into_iter().filter(|(call, _)| !returned.contains(call)).map(|(_, tool)| tool).collect();
    tools.drain(..tools.len().saturating_sub(MAX_WAITING_TOOLS));
    let waiting = shells.into_iter().filter(|(call, _)| !returned.contains(call)).map(|(_, shell)| shell).collect();
    let background = backgrounded
        .into_iter()
        .filter(|(call, _)| !ended.contains(call))
        .filter_map(|(call, output)| Some((RunningShell { background: true, ..commands.remove(&call)? }, output)))
        .collect();
    if kind == TranscriptKind::Claude && !sidechain {
        mark_model_changes(&mut entries);
    }
    (entries, calls, ShellCalls { waiting, tools, background, ran: newest_shells(ran) })
}

/// The model of the Claude answer record `value`, onto the answer entry
/// `entries[before..]` just made from it. Every answer carries it until
/// [`mark_model_changes`] keeps only the one worth a chip.
fn note_answer_model(entries: &mut [TranscriptEntry], before: usize, value: &Value, kind: TranscriptKind, sidechain: bool) {
    if kind != TranscriptKind::Claude || sidechain {
        return;
    }
    let model = value.pointer("/message/model").and_then(Value::as_str).and_then(agent_session::clean_model_name);
    if let Some(entry) = entries.get_mut(before).filter(|entry| entry.kind == "answer") {
        entry.model = model;
    }
}

/// Leave [`TranscriptEntry::model`] on a turn's final answer only where the
/// model differs from the turn before's: the first turn read has nothing to
/// differ from, and a `/model` divider between the two turns (a prompt
/// holding the setting it left) already says the switch, so that turn's
/// answer says nothing again.
fn mark_model_changes(entries: &mut [TranscriptEntry]) {
    let mut previous: Option<String> = None;
    let mut divider = false;
    let mut last: Option<usize> = None;
    for index in 0..=entries.len() {
        let prompt = entries.get(index).is_some_and(|entry| entry.kind == "prompt");
        if index == entries.len() || prompt {
            if let Some(done) = last.take() {
                let model = entries[done].model.clone();
                if divider || previous.is_none() || model == previous {
                    entries[done].model = None;
                }
                previous = model;
                divider = false;
            }
        }
        let Some(entry) = entries.get(index) else { break };
        if prompt {
            divider |= entry.setting.is_some() && entry.text.split_whitespace().next() == Some("/model");
        } else if entry.kind == "answer" && entry.model.is_some() {
            if let Some(earlier) = last.replace(index) {
                entries[earlier].model = None;
            }
        }
    }
}

/// What one record contributes.
pub(super) enum Record {
    /// A prompt or an answer.
    Turn(&'static str, String),
    /// The words typed after a command Claude refused as unknown, recorded
    /// apart from it ([`claude_unknown_command`]): they join that prompt.
    CommandArgs(String),
    /// What the slash command `command` (`/model`) just recorded left set
    /// ([`claude_command_setting`]): it joins that command's prompt.
    CommandSetting { command: &'static str, value: String },
    /// A plan put up for approval: an answer, marked as the plan.
    Plan(String),
    /// A subagent spawned by tool call `call`, sent to do `task`.
    Spawn { call: String, task: String, kind: Option<String> },
    /// A `Workflow` run started by tool call `call`, titled `title`.
    Workflow { call: String, title: String },
    /// A tool call other than a shell, a question or a spawn's own record.
    Tool { call: String, tool: WaitingTool },
    /// A shell command started by tool call `call`.
    Shell { call: String, shell: RunningShell },
    /// Questions put to the user by tool call `call`, not yet answered.
    Question { call: String, questions: Vec<AskedQuestion> },
}

/// What one Copilot event adds to the conversation: a prompt, an answer, a
/// shell it started (`bash`) or a subagent it spawned (`task`).
fn copilot_records(value: &Value) -> Vec<Record> {
    use crate::services::copilot_session as copilot;
    if let Some(text) = copilot::prompt_in_record(value) {
        return vec![Record::Turn("prompt", text)];
    }
    if let Some(text) = copilot::answer_in_record(value) {
        return vec![Record::Turn("answer", text)];
    }
    if let Some((call, task, kind)) = copilot::spawn_in_record(value) {
        return vec![Record::Spawn { call, task, kind: Some(kind.unwrap_or_else(|| "general-purpose".to_string())) }];
    }
    if let Some((call, command, description)) = copilot::shell_in_record(value) {
        let Some(raw) = clean_text(&command) else { return Vec::new() };
        let cut = raw.chars().count() > MAX_SHELL_CHARS;
        let command = if cut { raw.chars().take(MAX_SHELL_CHARS).collect() } else { raw };
        let description = description
            .as_deref()
            .and_then(clean_text)
            .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_SHELL_DESCRIPTION_CHARS).collect());
        return vec![Record::Shell { call, shell: RunningShell { command, description, cut, ..Default::default() } }];
    }
    Vec::new()
}
