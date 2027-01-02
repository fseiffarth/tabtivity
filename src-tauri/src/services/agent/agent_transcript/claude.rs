//! Claude's records: the turns, commands, tool calls, plans, questions and
//! spawns each one holds.

use super::*;

/// The tool calls a Claude `user` record carries the results of.
pub(super) fn claude_tool_results(value: &Value) -> Vec<String> {
    if value.get("type").and_then(Value::as_str) != Some("user") {
        return Vec::new();
    }
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))
        .filter_map(|b| b.get("tool_use_id").and_then(Value::as_str).map(str::to_string))
        .collect()
}

/// A Claude record as turns: a `user` record that is a prompt (the same
/// reading the last-prompt line makes — tool results, meta notes and
/// reminders are not), a slash command a `local_command` system record holds,
/// a prompt the user queued mid-turn (the prompt chart's
/// reading), or an `assistant` record's text blocks, the plan its
/// `ExitPlanMode` call put up, the subagents its `Agent` calls spawned and
/// the questions its `AskUserQuestion` calls asked. Thinking and other tool-use blocks are stepped over, as is a sidechain (a
/// subagent's) record, and a `<synthetic>` one Claude writes for itself
/// ("No response requested." on a resume) unless it reports an API error.
pub(super) fn claude_records(value: &Value, subagent_file: bool) -> Vec<Record> {
    let sidechain = value.get("isSidechain").and_then(Value::as_bool) == Some(true);
    let placeholder = value.pointer("/message/model").and_then(Value::as_str) == Some("<synthetic>")
        && value.get("isApiErrorMessage").and_then(Value::as_bool) != Some(true);
    match value.get("type").and_then(Value::as_str) {
        // Esc mid-turn: Claude notes it as a user record of its own words.
        Some("user") => claude_interrupt(value)
            .map(|text| Record::Turn("interrupted", text))
            .or_else(|| agent_session::claude_prompt_in_record(value).map(|text| Record::Turn("prompt", text)))
            .or_else(|| claude_command_setting(value))
            .into_iter()
            .collect(),
        // A slash command typed at the prompt, as current releases record it,
        // or one Claude refused as unknown.
        Some("system") if !sidechain => match agent_session::claude_local_command(value) {
            Some(text) => vec![Record::Turn("prompt", text)],
            None => match claude_command_setting(value) {
                Some(setting) => vec![setting],
                None => claude_unknown_command(value),
            },
        },
        // A prompt typed while Claude was working lives only here.
        Some("attachment") if !sidechain => agent_session::claude_queued_prompt(value)
            .map(|text| Record::Turn("prompt", text))
            .into_iter()
            .collect(),
        Some("assistant") if !sidechain && !placeholder => {
            let Some(content) = value.get("message").and_then(|m| m.get("content")) else {
                return Vec::new();
            };
            let (text, tools) = match content {
                Value::String(text) => (text.clone(), Vec::new()),
                Value::Array(blocks) => (
                    blocks
                        .iter()
                        .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                        .filter_map(|b| b.get("text").and_then(Value::as_str))
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                    blocks
                        .iter()
                        .flat_map(|b| {
                            let specific = claude_plan(b)
                                .or_else(|| claude_spawn(b))
                                .or_else(|| claude_workflow(b))
                                .or_else(|| claude_shell(b))
                                .or_else(|| claude_question(b))
                                .or_else(|| subagent_file.then(|| claude_handback_answer(b)).flatten());
                            claude_tool(b).into_iter().chain(specific)
                        })
                        .collect(),
                ),
                _ => return Vec::new(),
            };
            let text = text.trim();
            (!text.is_empty())
                .then(|| Record::Turn("answer", text.to_string()))
                .into_iter()
                .chain(tools)
                .collect()
        }
        _ => Vec::new(),
    }
}

/// The confirmation Claude writes when a `/model` or `/effort` is answered
/// (`<local-command-stdout>Set model to `Fable 5.2``), as the setting it
/// names. Older releases write it as a `user` record, current ones as a
/// `local_command` system record.
fn claude_command_setting(value: &Value) -> Option<Record> {
    if let Some(model) = agent_session::claude_model_switch_label(value) {
        return Some(Record::CommandSetting { command: "/model", value: model });
    }
    claude_effort_switch(value).map(|level| Record::CommandSetting { command: "/effort", value: level })
}

/// Claude can write a subagent's final report as the input to this tool
/// instead of a text block. Read it from the subagent's own conversation.
fn claude_handback_answer(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("SubagentHandback")
    {
        return None;
    }
    Some(Record::Turn("answer", block.pointer("/input/message")?.as_str()?.to_string()))
}

/// A slash command Claude refused as unknown (2.1.323): it runs nothing and
/// records no prompt, only its own warning — an `informational` system record
/// `Unknown command: /simplity. Did you mean /simplify?` and, when words
/// followed the command, a second one `Args from unknown skill: <words>`. The
/// first becomes the command's prompt with Claude's words as the answer, the
/// second the prompt's words ([`Record::CommandArgs`]), so the chat shows what
/// was typed and why nothing came of it instead of waiting for a turn.
fn claude_unknown_command(value: &Value) -> Vec<Record> {
    if value.get("subtype").and_then(Value::as_str) != Some("informational") {
        return Vec::new();
    }
    let Some(text) = value.get("content").and_then(Value::as_str).map(str::trim) else {
        return Vec::new();
    };
    if let Some(args) = text.strip_prefix("Args from unknown skill:") {
        return vec![Record::CommandArgs(args.trim().to_string())];
    }
    let Some(rest) = text.strip_prefix("Unknown command: /") else {
        return Vec::new();
    };
    let name: String = rest.chars().take_while(|c| !c.is_whitespace() && *c != '.').collect();
    if name.is_empty() {
        return Vec::new();
    }
    vec![Record::Turn("prompt", format!("/{name}")), Record::Turn("answer", text.to_string())]
}

/// The notice Claude writes when the user cuts a turn off —
/// `[Request interrupted by user]`, `… for tool use]` — as a string or as a
/// lone text block of a `user` record. `None` for anything else.
pub(super) fn claude_interrupt(value: &Value) -> Option<String> {
    if value.get("isMeta").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let text = match value.pointer("/message/content")? {
        Value::String(text) => text.as_str(),
        Value::Array(blocks) => match blocks.as_slice() {
            [block] if block.get("type").and_then(Value::as_str) == Some("text") => block.get("text")?.as_str()?,
            _ => return None,
        },
        _ => return None,
    };
    let text = text.trim();
    (text.starts_with("[Request interrupted") && text.ends_with(']')).then(|| text.to_string())
}

/// Any `tool_use` block but a shell's (`shells`) and a question's (`blocking`
/// entry): the tool and, for the file tools and `WebFetch`, what it acts on.
/// A name that is no tool name (other characters, too long) is not listed.
fn claude_tool(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
        return None;
    }
    let name = block.get("name")?.as_str()?;
    if !tool_name_ok(name) || matches!(name, "Bash" | "AskUserQuestion") {
        return None;
    }
    let key = match subject_kind(name) {
        Some(SubjectKind::Path) if name == "NotebookEdit" => "notebook_path",
        Some(SubjectKind::Path) => "file_path",
        Some(SubjectKind::Url) => "url",
        None => "",
    };
    let subject = block
        .get("input")
        .and_then(|input| input.get(key))
        .and_then(Value::as_str)
        .and_then(clean_text)
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_TOOL_SUBJECT_CHARS).collect())
        .unwrap_or_default();
    Some(Record::Tool { call: block.get("id")?.as_str()?.to_string(), tool: WaitingTool { name: name.to_string(), subject, at: None } })
}

/// An `ExitPlanMode` `tool_use` block: the plan Claude put up for approval.
fn claude_plan(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("ExitPlanMode")
    {
        return None;
    }
    let plan = block.get("input")?.get("plan")?.as_str()?.trim();
    (!plan.is_empty()).then(|| Record::Plan(plan.to_string()))
}

/// An `AskUserQuestion` `tool_use` block: the questions, with their rows.
fn claude_question(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("AskUserQuestion")
    {
        return None;
    }
    let call = block.get("id")?.as_str()?.to_string();
    let field = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).and_then(bounded_line);
    let questions: Vec<AskedQuestion> = block
        .get("input")?
        .get("questions")?
        .as_array()?
        .iter()
        .filter_map(|q| {
            Some(AskedQuestion {
                header: field(q, "header"),
                question: field(q, "question")?,
                options: q
                    .get("options")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|o| {
                        Some(AskedOption {
                            label: field(o, "label")?,
                            description: field(o, "description"),
                            preview: o.get("preview").and_then(Value::as_str).and_then(bounded_preview),
                            chosen: false,
                        })
                    })
                    .collect(),
                multi_select: q.get("multiSelect").and_then(Value::as_bool) == Some(true),
                answer: None,
            })
        })
        .collect();
    let questions = cap_questions(questions);
    (!questions.is_empty()).then_some(Record::Question { call, questions })
}

/// A `Bash` `tool_use` block: the command, and the description Claude gave it.
fn claude_shell(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || block.get("name").and_then(Value::as_str) != Some("Bash")
    {
        return None;
    }
    let call = block.get("id")?.as_str()?.to_string();
    let input = block.get("input")?;
    let raw = clean_text(input.get("command")?.as_str()?)?;
    let cut = raw.chars().count() > MAX_SHELL_CHARS;
    let command = if cut { raw.chars().take(MAX_SHELL_CHARS).collect() } else { raw };
    let description = input
        .get("description")
        .and_then(Value::as_str)
        .and_then(clean_text)
        .map(|text| text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(MAX_SHELL_DESCRIPTION_CHARS).collect());
    Some(Record::Shell { call, shell: RunningShell { command, description, cut, ..Default::default() } })
}

/// A `tool_use` block that spawns a subagent — `Agent`, `Task` before it was
/// renamed — with the short description Claude gave it, or the start of the
/// task itself when it gave none.
fn claude_spawn(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use")
        || !matches!(block.get("name").and_then(Value::as_str), Some("Agent" | "Task"))
    {
        return None;
    }
    let input = block.get("input");
    let field = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    Some(Record::Spawn {
        call: block.get("id").and_then(Value::as_str)?.to_string(),
        task: field("description").or_else(|| field("prompt")).unwrap_or_default().to_string(),
        kind: Some(field("subagent_type").unwrap_or("general-purpose").to_string()),
    })
}

/// A `Workflow` `tool_use` block: a run of agents the script starts, titled by
/// the script's own `description` (its `meta`) until the launch result names
/// the run.
fn claude_workflow(block: &Value) -> Option<Record> {
    if block.get("type").and_then(Value::as_str) != Some("tool_use") || block.get("name").and_then(Value::as_str) != Some("Workflow") {
        return None;
    }
    let input = block.get("input");
    let field = |key: &str| input.and_then(|i| i.get(key)).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let described = field("script").and_then(|script| {
        let rest = script.split("description:").nth(1)?.trim_start();
        let quote = rest.chars().next().filter(|quote| matches!(quote, '\'' | '"' | '`'))?;
        Some(rest[1..].split(quote).next()?.to_string())
    });
    Some(Record::Workflow {
        call: block.get("id").and_then(Value::as_str)?.to_string(),
        title: described.or_else(|| field("name").map(str::to_string)).unwrap_or_default(),
    })
}

/// The run a Claude `user` record says a `Workflow` call launched
/// (`toolUseResult`): the call, the run id its folder is named by, the
/// workflow's name and its summary.
pub(super) fn claude_workflow_launch(value: &Value) -> Option<(String, WorkflowRun)> {
    let result = value.get("toolUseResult")?;
    if result.get("taskType").and_then(Value::as_str) != Some("local_workflow") {
        return None;
    }
    let text = |key: &str| result.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
    let run = text("runId").filter(|id| id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))?;
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let call = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?.get("tool_use_id")?.as_str()?;
    Some((call.to_string(), WorkflowRun { run, name: text("workflowName"), summary: text("summary") }))
}

/// A `Workflow` call's entry once its run is known: the run's handle, and the
/// title and name its launch result gave.
pub(super) fn name_workflow(entry: &mut TranscriptEntry, run: &WorkflowRun) {
    entry.subagent = Some(subagent_token(&run.run));
    let titled = agent_entry(run.summary.as_deref().unwrap_or(&entry.text), run.name.as_deref().or(entry.role.as_deref()), None);
    if let Some(titled) = titled {
        (entry.text, entry.cut, entry.role) = (titled.text, titled.cut, titled.role);
    }
}

/// A launched `Workflow` run, as its launch result names it.
pub(super) struct WorkflowRun {
    pub(super) run: String,
    pub(super) name: Option<String>,
    pub(super) summary: Option<String>,
}
