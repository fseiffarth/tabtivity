//! The facts beside the conversation, each off the newest record that carries
//! it: folder, model, effort, context card, tokens, prompt cache, context left
//! and Codex's rate limits.

use super::*;

/// Fill what the hook's `.window` record adds to a Claude tab's own read: the
/// share of the window the newest answer leaves free (`context_left`, where
/// no record or answer, or a newer compaction, omits it), and the model where
/// the transcript names none yet — a first turn still running.
pub(super) fn apply_window(read: &mut AgentTranscript, window: Option<agent_session::ContextWindow>) {
    let Some(window) = window else { return };
    let left = read.context_used.and_then(|used| context_left_in(window.size, used));
    if let Some(left) = left.filter(|_| read.usage.as_ref().is_none_or(|usage| usage.context_left.is_none())) {
        read.usage.get_or_insert_with(Default::default).context_left = Some(left);
    }
    if read.available && !read.unchanged && read.model.is_none() {
        read.model = window.model;
    }
}

/// The folder the newest record of `text` names ([`AgentTranscript::cwd`]):
/// Claude's `cwd` on a record of the session's own — a subagent's record in
/// the session's file is its folder, not the session's — and Codex's
/// `turn_context` (or, before the first turn, `session_meta`).
pub(super) fn newest_cwd(text: &str, kind: TranscriptKind, sidechain: bool) -> Option<String> {
    text.lines().rev().filter(|line| line.contains("\"cwd\"")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let cwd = match kind {
            TranscriptKind::Claude => {
                if !sidechain && value.get("isSidechain").and_then(Value::as_bool) == Some(true) {
                    return None;
                }
                value.get("cwd")
            }
            TranscriptKind::Codex => {
                if !matches!(value.get("type").and_then(Value::as_str), Some("turn_context" | "session_meta")) {
                    return None;
                }
                value.pointer("/payload/cwd")
            }
            TranscriptKind::Copilot => {
                if !matches!(value.get("type").and_then(Value::as_str), Some("session.start" | "session.resume")) {
                    return None;
                }
                value.pointer("/data/context/cwd")
            }
        };
        cwd.and_then(Value::as_str).filter(|cwd| !cwd.is_empty()).map(str::to_string)
    })
}

/// The model the newest record in `lines` names, as the tab's model tag
/// reads it ([`agent_session::model_in_record`]).
pub(super) fn newest_model(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    lines.iter().rev().find_map(|line| agent_session::model_in_record(line, kind))
}

/// The reasoning effort the newest record in `lines` names
/// ([`AgentTranscript::effort`]).
pub(super) fn newest_effort(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    lines.iter().rev().filter(|line| line.contains("ffort")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let effort = match (kind, value.get("type").and_then(Value::as_str)?) {
            (TranscriptKind::Claude, "assistant") => value.get("effort")?.as_str()?.to_string(),
            (TranscriptKind::Claude, "user" | "system") => claude_effort_switch(&value)?,
            (TranscriptKind::Codex, "turn_context") => value.pointer("/payload/effort")?.as_str()?.to_string(),
            (TranscriptKind::Copilot, "session.model_change") => crate::services::copilot_session::effort_in_record(&value)?.to_string(),
            _ => return None,
        };
        let effort = effort.trim().to_lowercase();
        (!effort.is_empty() && effort.len() <= 16 && effort.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then_some(effort)
    })
}

/// The level a `/effort` set, from the confirmation Claude writes as a user
/// record (`<local-command-stdout>Set effort level to high (this session
/// only): …`, or `Effort 'max' exceeds the cap for … set to 'high' instead`)
/// — the session's next answer is the first to carry it otherwise.
pub(super) fn claude_effort_switch(value: &Value) -> Option<String> {
    let content = agent_session::claude_command_content(value)?;
    let body = content.trim_start().strip_prefix("<local-command-stdout>")?;
    let body = crate::services::agent_usage::strip_ansi(body);
    let level = if let Some(rest) = body.strip_prefix("Set effort level to ") {
        rest.split(|c: char| c.is_whitespace() || c == ':' || c == '<').next()?.to_string()
    } else if body.starts_with("Effort '") {
        body.split(" set to '").nth(1)?.split('\'').next()?.to_string()
    } else {
        return None;
    };
    Some(level)
}

/// Longest `/context` card kept: its listings grow with every MCP tool and
/// skill, and the file is written by the agent.
const MAX_CONTEXT_CARD: usize = 64 * 1024;

/// The newest `/context` card in `lines` ([`AgentTranscript::context_card`]):
/// a `<local-command-stdout>` that opens with Claude's `Context Usage`
/// heading. A sidechain's is never the session's.
pub(super) fn newest_context_card(lines: &[&str], kind: TranscriptKind) -> Option<String> {
    if kind != TranscriptKind::Claude {
        return None;
    }
    lines.iter().rev().filter(|line| line.contains("Context Usage")).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        let content = agent_session::claude_command_content(&value)?;
        let body = content.trim_start().strip_prefix("<local-command-stdout>")?;
        let body = body.trim_end().strip_suffix("</local-command-stdout>").unwrap_or(body);
        let card = crate::services::agent_usage::strip_ansi(body);
        let card = card.trim_end();
        if !card.trim_start().starts_with("Context Usage") {
            return None;
        }
        Some(card[..card.floor_char_boundary(MAX_CONTEXT_CARD)].to_string())
    })
}

/// The tokens the newest record in `lines` that carries usage counts
/// ([`AgentTranscript::tokens`]): a Claude assistant message's input, cache
/// and output tokens together, a Codex `token_count`'s last request, or the
/// context window Copilot's `session.usage_info` reports in use.
pub(super) fn newest_tokens(lines: &[&str], kind: TranscriptKind) -> Option<u64> {
    let needle = match kind {
        TranscriptKind::Claude => "\"usage\"",
        TranscriptKind::Codex => "\"token_count\"",
        TranscriptKind::Copilot => "\"session.usage_info\"",
    };
    lines.iter().rev().filter(|line| line.contains(needle)).find_map(|line| {
        let value = serde_json::from_str::<Value>(line).ok()?;
        match kind {
            TranscriptKind::Claude => {
                let message = value.get("message").filter(|_| value.get("type").and_then(Value::as_str) == Some("assistant"))?;
                let usage = message.get("usage")?;
                let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
                let total = count("input_tokens")
                    + count("cache_creation_input_tokens")
                    + count("cache_read_input_tokens")
                    + count("output_tokens");
                (total > 0).then_some(total)
            }
            TranscriptKind::Codex => value
                .get("payload")
                .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))?
                .pointer("/info/last_token_usage/total_tokens")?
                .as_u64(),
            TranscriptKind::Copilot => crate::services::copilot_session::tokens_in_record(&value),
        }
    })
}

/// How long OpenAI keeps a prompt cache after the request that wrote it.
const CODEX_CACHE_TTL_SECS: u32 = 30 * 60;
const CLAUDE_CACHE_TTL_LONG_SECS: u32 = 60 * 60;
const CLAUDE_CACHE_TTL_SHORT_SECS: u32 = 5 * 60;

/// The record's own `timestamp` (RFC 3339), as epoch milliseconds.
fn record_ms(value: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(value.get("timestamp")?.as_str()?)
        .ok()
        .map(|at| at.timestamp_millis())
}

/// The [`PromptCache`] the newest answer in `lines` left. `None` for a CLI
/// whose record does not say, or a Claude session none of whose requests in
/// the tail says how long its cache writes live.
pub(super) fn newest_prompt_cache(lines: &[&str], kind: TranscriptKind) -> Option<PromptCache> {
    match kind {
        TranscriptKind::Claude => claude_prompt_cache(lines),
        TranscriptKind::Codex => lines.iter().rev().filter(|line| line.contains("\"token_count\"")).find_map(|line| {
            let value = serde_json::from_str::<Value>(line).ok()?;
            let payload = value
                .get("payload")
                .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))?;
            let context_tokens = payload.pointer("/info/last_token_usage/total_tokens")?.as_u64().filter(|n| *n > 0)?;
            Some(PromptCache { last_at_ms: record_ms(&value)?, ttl_secs: CODEX_CACHE_TTL_SECS, context_tokens })
        }),
        TranscriptKind::Copilot => None,
    }
}

/// The tokens a Claude record's request carried — the context it sent plus
/// what came back — when it is a main-conversation answer that reached the
/// cache (a synthetic one, an API error or an interrupt, reached none).
fn claude_answer_tokens(value: &Value) -> Option<u64> {
    if value.get("type").and_then(Value::as_str) != Some("assistant")
        || value.get("isSidechain").and_then(Value::as_bool) == Some(true)
    {
        return None;
    }
    let usage = value.pointer("/message/usage")?;
    let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
    let total = count("input_tokens")
        + count("cache_creation_input_tokens")
        + count("cache_read_input_tokens")
        + count("output_tokens");
    (total > 0).then_some(total)
}

/// What a Claude conversation's context holds now, from `lines`: the newest
/// main-conversation answer's tokens. `None` with no answer in the read, or
/// when a compaction (`compact_boundary`, its summary) is newer than the
/// newest answer — that answer's figure is the context from before it, and
/// the next answer says the new one.
pub(super) fn claude_context_used(lines: &[&str]) -> Option<u64> {
    for line in lines.iter().rev() {
        let compacted = line.contains("compact_boundary") || line.contains("isCompactSummary");
        if !compacted && !line.contains("\"usage\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value.get("subtype").and_then(Value::as_str) == Some("compact_boundary")
            || value.get("isCompactSummary").and_then(Value::as_bool) == Some(true)
        {
            return None;
        }
        if let Some(total) = claude_answer_tokens(&value) {
            return Some(total);
        }
    }
    None
}

/// Percent of a `window`-token context that `used` tokens leave free.
pub(crate) fn context_left_in(window: u64, used: u64) -> Option<u8> {
    if window == 0 {
        return None;
    }
    let left = window.saturating_sub(used) as f64 / window as f64 * 100.0;
    Some(left.clamp(0.0, 100.0).round() as u8)
}

/// Claude's: the newest answer's time and tokens, and the lifetime of the
/// newest cache write at or before it — an answer that only read the cache
/// says nothing about how long it lives.
fn claude_prompt_cache(lines: &[&str]) -> Option<PromptCache> {
    let mut newest: Option<(i64, u64)> = None;
    for line in lines.iter().rev().filter(|line| line.contains("\"usage\"")) {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        if value.get("type").and_then(Value::as_str) != Some("assistant")
            || value.get("isSidechain").and_then(Value::as_bool) == Some(true)
        {
            continue;
        }
        let Some(usage) = value.pointer("/message/usage") else { continue };
        let count = |name: &str| usage.get(name).and_then(Value::as_u64).unwrap_or(0);
        let total = count("input_tokens")
            + count("cache_creation_input_tokens")
            + count("cache_read_input_tokens")
            + count("output_tokens");
        // A synthetic record (an API error, an interrupt) reached no cache.
        if total == 0 {
            continue;
        }
        if newest.is_none() {
            newest = Some((record_ms(&value)?, total));
        }
        let written = |name: &str| usage.pointer(&format!("/cache_creation/{name}")).and_then(Value::as_u64).unwrap_or(0);
        let ttl_secs = if written("ephemeral_1h_input_tokens") > 0 {
            CLAUDE_CACHE_TTL_LONG_SECS
        } else if written("ephemeral_5m_input_tokens") > 0 {
            CLAUDE_CACHE_TTL_SHORT_SECS
        } else {
            continue;
        };
        let (last_at_ms, context_tokens) = newest?;
        return Some(PromptCache { last_at_ms, ttl_secs, context_tokens });
    }
    None
}

/// Tokens Codex counts as the fixed cost of any conversation (instructions,
/// tools) and leaves out of its "context left" — the footer's own baseline.
const CODEX_BASELINE_TOKENS: i64 = 12_000;
/// A window this long or shorter is the session one; longer is the week.
const SESSION_WINDOW_MAX_MINUTES: i64 = 24 * 60;

/// The newest context and rate-limit figures in a Codex rollout's `lines`.
/// Each comes from the newest `token_count` event that carries it: an event
/// can hold the limits without the token counts, or the other way round.
pub(crate) fn codex_usage(lines: &[&str]) -> Option<TranscriptUsage> {
    let mut usage = TranscriptUsage::default();
    let mut limits_read = false;
    for line in lines.iter().rev() {
        if usage.context_left.is_some() && limits_read {
            break;
        }
        if !line.contains("\"token_count\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(payload) = value
            .get("payload")
            .filter(|p| p.get("type").and_then(Value::as_str) == Some("token_count"))
        else {
            continue;
        };
        if usage.context_left.is_none() {
            usage.context_left = payload.get("info").and_then(codex_context_left);
        }
        if !limits_read {
            if let Some(limits) = payload.get("rate_limits").filter(|l| l.is_object()) {
                limits_read = true;
                for (key, fallback_session) in [("primary", true), ("secondary", false)] {
                    let Some(window) = limits.get(key).filter(|w| w.is_object()) else {
                        continue;
                    };
                    let Some(used) = window.get("used_percent").and_then(Value::as_f64) else {
                        continue;
                    };
                    let reading = UsageWindow {
                        used: used.clamp(0.0, 100.0).round() as u8,
                        resets_at: window.get("resets_at").and_then(Value::as_u64),
                    };
                    let session = window
                        .get("window_minutes")
                        .and_then(Value::as_i64)
                        .map_or(fallback_session, |minutes| minutes <= SESSION_WINDOW_MAX_MINUTES);
                    let slot = if session { &mut usage.session } else { &mut usage.week };
                    slot.get_or_insert(reading);
                }
            }
        }
    }
    (usage != TranscriptUsage::default()).then_some(usage)
}

/// Codex's "context left": the last request's tokens against the model's
/// window, both less the baseline every conversation carries.
fn codex_context_left(info: &Value) -> Option<u8> {
    let window = info.get("model_context_window")?.as_i64()?;
    let used = info.get("last_token_usage")?.get("total_tokens")?.as_i64()?;
    if window <= CODEX_BASELINE_TOKENS {
        return None;
    }
    let effective = window - CODEX_BASELINE_TOKENS;
    let used = (used - CODEX_BASELINE_TOKENS).max(0);
    let left = (effective - used).max(0) as f64 / effective as f64 * 100.0;
    Some(left.clamp(0.0, 100.0).round() as u8)
}
