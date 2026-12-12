//! The local-model speed test: one fixed prompt sent to a model on Ollama or
//! on a saved runtime, and what it took — prompt reading and generation in
//! tokens per second, time to the first token, the load. The last result per
//! model is kept in `<state_dir>/model-speeds.json` and shown beside the model
//! (Models view rows, the "+" menu's local-model picker).
//!
//! * **Exact where the engine says.** Ollama's `/api/generate` answers its own
//!   counts and durations (`eval_*`, `prompt_eval_*`, `load_duration`);
//!   llama-server ends its stream with `timings`. Those samples are
//!   [`Source::Engine`]. A runtime that sends neither is timed here from the
//!   stream ([`Source::Measured`]): generation from the first to the last
//!   token, no prompt rate (the wait before the first token mixes reading the
//!   prompt with a load).
//! * **The prompt never hits a cache.** A fresh run mark leads it, so every run
//!   reads the whole prompt again (`docs/context/local_runtimes.md`: hybrid
//!   models roll back to checkpoints; a cached prefix would report thousands of
//!   tokens per second).
//! * **Nothing of the user's goes out.** The prompt is fixed text; the only
//!   model named is one the endpoint lists (an Ollama cloud model is refused:
//!   it runs on ollama.com, not here). One test at a time across the app.
//!
//! AppHandle-free; the commands are `commands::model_speed`.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use crate::services::model_queue as queue;

/// Another test is running.
pub const BUSY: &str = "model_speed_busy";
/// The model answered no token at all.
pub const NO_OUTPUT: &str = "model_speed_no_output";
/// The answer did not carry what a sample needs.
pub const BAD_ANSWER: &str = "model_speed_bad_answer";

/// Tokens the model is asked to write.
pub const GEN_TOKENS: u64 = 128;
/// Samples kept, newest first.
const MAX_SAMPLES: usize = 200;
/// How long a runtime's stream may stay silent: a cold load of a large model
/// sends nothing until it is resident.
const STREAM_IDLE: Duration = Duration::from_secs(600);

/// Where a sample's rates come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The engine's own counts and durations.
    Engine,
    /// Timed by this app from the stream.
    Measured,
}

/// One speed test's result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedSample {
    /// The saved runtime's id; `None` for Ollama.
    pub runtime: Option<String>,
    /// The model as its endpoint lists it.
    pub model: String,
    /// When it ran, Unix seconds.
    pub at: u64,
    pub prompt_tokens: Option<u64>,
    /// Prompt reading, tokens per second.
    pub prompt_tps: Option<f64>,
    pub gen_tokens: Option<u64>,
    /// Generation, tokens per second.
    pub gen_tps: Option<f64>,
    pub first_token_ms: Option<u64>,
    /// Loading the model into memory first (Ollama says; 0 when it was resident).
    pub load_ms: Option<u64>,
    pub total_ms: u64,
    pub source: Source,
}

/// The file's shape.
#[derive(Debug, Default, Serialize, Deserialize)]
struct SpeedFile {
    #[serde(default)]
    samples: Vec<SpeedSample>,
}

fn file_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("model-speeds.json")
}

/// Every kept sample, newest first. A missing or unreadable file is none.
pub fn samples() -> Vec<SpeedSample> {
    crate::storage::read_json::<SpeedFile>(&file_path()).map(|f| f.samples).unwrap_or_default()
}

/// Keep `sample` as its model's latest, replacing the one before.
fn record(sample: &SpeedSample) -> Result<(), String> {
    crate::storage::patch_json(&file_path(), SpeedFile::default(), |file| {
        keep(&mut file.samples, sample.clone());
        Ok(())
    })
}

/// `sample` first, its model's earlier sample dropped, at most
/// [`MAX_SAMPLES`]. Pure.
fn keep(samples: &mut Vec<SpeedSample>, sample: SpeedSample) {
    samples.retain(|s| !(s.runtime == sample.runtime && s.model == sample.model));
    samples.insert(0, sample);
    samples.truncate(MAX_SAMPLES);
}

/// The one test allowed at a time; released on drop.
struct Running;

static RUNNING: AtomicBool = AtomicBool::new(false);

impl Running {
    fn claim() -> Result<Running, String> {
        RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| Running)
            .map_err(|_| BUSY.to_string())
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

/// The paragraph the prompt repeats: plain prose, so every tokenizer reads it
/// at an ordinary rate.
const FILLER: &str = "The harbour wakes before the town does. Fishing boats slip their moorings \
in the grey light, gulls follow the nets, and the smell of diesel and salt drifts up the narrow \
streets. By seven the bakery has opened its shutters, the ferry has sounded twice, and the old \
lighthouse keeper has written the night's weather into a ledger that nobody has read in years.";

/// The fixed prompt (about a thousand tokens), led by `run_mark` so no cache
/// holds any of it. Pure.
pub fn prompt(run_mark: &str) -> String {
    let mut text = format!("Run {run_mark}.\n\n");
    for _ in 0..12 {
        text.push_str(FILLER);
        text.push_str("\n\n");
    }
    text.push_str(
        "Using the text above only as a mood, write a long, detailed story about the lighthouse keeper. \
Keep writing; do not summarise or stop early.",
    );
    text
}

/// What makes one run's prompt differ from every other's. Not a secret and not
/// cryptographic: it only has to be new.
fn new_run_mark() -> String {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{:x}-{:x}", nanos, std::process::id())
}

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// `count` tokens over `ns` nanoseconds; none for an empty count or duration. Pure.
fn rate(count: Option<u64>, ns: Option<u64>) -> Option<f64> {
    match (count, ns) {
        (Some(c), Some(ns)) if c > 0 && ns > 0 => Some(c as f64 / (ns as f64 / 1e9)),
        _ => None,
    }
}

// ── Ollama ─────────────────────────────────────────────────────────────────

/// The `/api/generate` body. The server's own keep-alive applies: a test
/// does not pin a model in memory.
fn ollama_body(model: &str, run_mark: &str) -> String {
    serde_json::json!({
        "model": model,
        "prompt": prompt(run_mark),
        "stream": false,
        "options": { "num_predict": GEN_TOKENS },
    })
    .to_string()
}

/// A sample from Ollama's non-streamed answer. Pure.
pub fn ollama_sample(body: &str, model: &str, total: Duration, at: u64) -> Result<SpeedSample, String> {
    let v: serde_json::Value = serde_json::from_str(body).map_err(|_| BAD_ANSWER.to_string())?;
    let n = |k: &str| v[k].as_u64();
    let eval_count = n("eval_count");
    if eval_count.unwrap_or(0) == 0 {
        return Err(NO_OUTPUT.to_string());
    }
    let ms = |ns: Option<u64>| ns.map(|ns| ns / 1_000_000);
    let load = n("load_duration");
    let prompt_eval = n("prompt_eval_duration");
    let first_token = match (load, prompt_eval) {
        (None, None) => None,
        (l, p) => Some(l.unwrap_or(0) + p.unwrap_or(0)),
    };
    Ok(SpeedSample {
        runtime: None,
        model: model.to_string(),
        at,
        prompt_tokens: n("prompt_eval_count"),
        prompt_tps: rate(n("prompt_eval_count"), prompt_eval),
        gen_tokens: eval_count,
        gen_tps: rate(eval_count, n("eval_duration")),
        first_token_ms: ms(first_token),
        load_ms: ms(load),
        total_ms: ms(n("total_duration")).unwrap_or(total.as_millis() as u64),
        source: Source::Engine,
    })
}

/// Test `model` on the configured Ollama. Blocking.
pub fn test_ollama(model: &str) -> Result<SpeedSample, String> {
    use crate::services::ollama_client as oc;
    let _one = Running::claim()?;
    // Only a model this Ollama has on disk: never a cloud one, never a name
    // Ollama would go and look up.
    let tags = oc::ollama_status_read("/api/tags")?;
    let listed = oc::installed_match(&tags, model).map_err(str::to_string)?;
    // The endpoint to itself (`services::model_queue`): nothing else is timed with it.
    let addr = oc::ollama_addr()?;
    let _turn = queue::wait_blocking(&queue::Ticket::new(&addr, &listed, queue::Class::Asked).alone(), None)?;
    let started = Instant::now();
    let body = oc::ollama_http_at(&addr, "POST", "/api/generate", Some(&ollama_body(&listed, &new_run_mark())), Duration::from_secs(600))?;
    let sample = ollama_sample(&body, &listed, started.elapsed(), now_secs())?;
    record(&sample)?;
    Ok(sample)
}

// ── Runtimes (OpenAI-compatible streams) ───────────────────────────────────

/// llama-server's `timings`: the prompt and the predicted tokens, each with
/// the milliseconds they took.
#[derive(Debug, Default, Clone, Copy)]
struct Timings {
    prompt_n: Option<u64>,
    prompt_ms: Option<f64>,
    predicted_n: Option<u64>,
    predicted_ms: Option<f64>,
}

/// What a chat-completion stream said, line by line.
#[derive(Debug, Default)]
pub struct Tally {
    first: Option<Duration>,
    last: Option<Duration>,
    /// Chunks that carried text (answer or reasoning).
    chunks: u64,
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    timings: Option<Timings>,
}

impl Tally {
    /// Read one line of the stream, `at` after the request was sent. Pure.
    pub fn feed(&mut self, line: &str, at: Duration) {
        let Some(data) = line.strip_prefix("data:").map(str::trim) else { return };
        if data == "[DONE]" {
            return;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else { return };
        let delta = &v["choices"][0]["delta"];
        let text = ["content", "reasoning_content", "reasoning"]
            .iter()
            .any(|k| delta[*k].as_str().is_some_and(|s| !s.is_empty()));
        if text {
            self.first.get_or_insert(at);
            self.last = Some(at);
            self.chunks += 1;
        }
        if let Some(usage) = v.get("usage").filter(|u| u.is_object()) {
            self.prompt_tokens = usage["prompt_tokens"].as_u64().or(self.prompt_tokens);
            self.completion_tokens = usage["completion_tokens"].as_u64().or(self.completion_tokens);
        }
        if let Some(t) = v.get("timings").filter(|t| t.is_object()) {
            self.timings = Some(Timings {
                prompt_n: t["prompt_n"].as_u64(),
                prompt_ms: t["prompt_ms"].as_f64(),
                predicted_n: t["predicted_n"].as_u64(),
                predicted_ms: t["predicted_ms"].as_f64(),
            });
        }
    }

    /// The sample this stream makes. Pure.
    pub fn sample(&self, runtime: &str, model: &str, total: Duration, at: u64) -> Result<SpeedSample, String> {
        let Some(first) = self.first else { return Err(NO_OUTPUT.to_string()) };
        let per_sec = |n: Option<u64>, ms: Option<f64>| match (n, ms) {
            (Some(n), Some(ms)) if n > 0 && ms > 0.0 => Some(n as f64 * 1000.0 / ms),
            _ => None,
        };
        let base = SpeedSample {
            runtime: Some(runtime.to_string()),
            model: model.to_string(),
            at,
            prompt_tokens: self.prompt_tokens,
            prompt_tps: None,
            gen_tokens: self.completion_tokens.or(Some(self.chunks)),
            gen_tps: None,
            first_token_ms: Some(first.as_millis() as u64),
            load_ms: None,
            total_ms: total.as_millis() as u64,
            source: Source::Measured,
        };
        if let Some(t) = self.timings {
            let gen_tps = per_sec(t.predicted_n, t.predicted_ms);
            if gen_tps.is_some() {
                return Ok(SpeedSample {
                    prompt_tokens: t.prompt_n.or(base.prompt_tokens),
                    prompt_tps: per_sec(t.prompt_n, t.prompt_ms),
                    gen_tokens: t.predicted_n,
                    gen_tps,
                    source: Source::Engine,
                    ..base
                });
            }
        }
        // From the first token to the last: the tokens after the first one.
        let span = self.last.unwrap_or(first).saturating_sub(first);
        let tokens = base.gen_tokens.unwrap_or(0);
        let gen_tps = (tokens > 1 && !span.is_zero()).then(|| (tokens - 1) as f64 / span.as_secs_f64());
        Ok(SpeedSample { gen_tps, ..base })
    }
}

/// The streamed chat-completion body; `usage` asks for the token counts.
fn chat_body(model: &str, run_mark: &str, usage: bool) -> String {
    let mut body = serde_json::json!({
        "model": model,
        "messages": [{ "role": "user", "content": prompt(run_mark) }],
        "max_tokens": GEN_TOKENS,
        "stream": true,
    });
    if usage {
        body["stream_options"] = serde_json::json!({ "include_usage": true });
    }
    body.to_string()
}

/// The queue a runtime's test waits in. A runtime on a connected machine is
/// an endpoint of its own: its address names that machine's loopback port,
/// which on this computer may be another server's.
fn queue_endpoint(target: &crate::services::local_runtime::http_local::Target) -> String {
    match &target.tunnel {
        Some(tunnel) => format!("runtime:{}", tunnel.runtime_id),
        None => target.addr.clone(),
    }
}

/// Test `model` on the saved runtime `id`. Blocking.
pub fn test_runtime(id: &str, model: &str) -> Result<SpeedSample, String> {
    use crate::services::local_runtime::{self as rt, http_local, Answer};
    let saved = rt::runtime_for(id)?;
    // Only a model the runtime lists (the seam's rule: an adapter never sends
    // one it did not list).
    let listed = match saved.runtime().list_models()? {
        Answer::Known(models) => models.into_iter().any(|m| m.id == model),
        Answer::Unsupported(_) => false,
    };
    if !listed || !rt::openai_compat::model_id_ok(model) {
        return Err(rt::MODEL_NOT_LISTED.to_string());
    }
    let _one = Running::claim()?;
    let target = saved.target();
    let path = format!("{}/v1/chat/completions", saved.base.prefix);
    let run_mark = new_run_mark();
    let _turn = queue::wait_blocking(&queue::Ticket::new(&queue_endpoint(&target), model, queue::Class::Asked).alone(), None)?;
    let started = Instant::now();
    let mut lines = match http_local::open_lines_with(&target, "POST", &path, Some(&chat_body(model, &run_mark, true)), STREAM_IDLE) {
        // A strict server may refuse `stream_options`: once more without.
        Err(e) if e.starts_with(&format!("{}: HTTP 4", rt::BAD_RESPONSE)) => {
            http_local::open_lines_with(&target, "POST", &path, Some(&chat_body(model, &run_mark, false)), STREAM_IDLE)?
        }
        other => other?,
    };
    let mut tally = Tally::default();
    while let Some(line) = lines.next_line()? {
        tally.feed(&line, started.elapsed());
    }
    let sample = tally.sample(id, model, started.elapsed(), now_secs())?;
    record(&sample)?;
    Ok(sample)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ollama_answers_become_an_engine_sample() {
        let body = r#"{"model":"m","response":"x","done":true,"total_duration":5000000000,
            "load_duration":1000000000,"prompt_eval_count":1000,"prompt_eval_duration":2000000000,
            "eval_count":128,"eval_duration":2000000000}"#;
        let s = ollama_sample(body, "m:latest", Duration::from_secs(9), 7).unwrap();
        assert_eq!(s.source, Source::Engine);
        assert_eq!(s.runtime, None);
        assert_eq!(s.model, "m:latest");
        assert_eq!(s.prompt_tps, Some(500.0));
        assert_eq!(s.gen_tps, Some(64.0));
        assert_eq!(s.first_token_ms, Some(3000));
        assert_eq!(s.load_ms, Some(1000));
        // Ollama's own total wins over the wall clock.
        assert_eq!(s.total_ms, 5000);
        assert_eq!(s.at, 7);
    }

    #[test]
    fn an_ollama_answer_without_tokens_is_no_sample() {
        assert_eq!(ollama_sample(r#"{"eval_count":0}"#, "m", Duration::ZERO, 0), Err(NO_OUTPUT.into()));
        assert_eq!(ollama_sample("not json", "m", Duration::ZERO, 0), Err(BAD_ANSWER.into()));
        // No durations: counts but no rates, never a made-up zero.
        let s = ollama_sample(r#"{"eval_count":5}"#, "m", Duration::from_millis(40), 0).unwrap();
        assert_eq!((s.gen_tps, s.prompt_tps, s.first_token_ms, s.total_ms), (None, None, None, 40));
    }

    #[test]
    fn llama_server_timings_make_an_engine_sample() {
        let mut t = Tally::default();
        t.feed(r#"data: {"choices":[{"delta":{"role":"assistant"}}]}"#, Duration::from_millis(100));
        t.feed(r#"data: {"choices":[{"delta":{"content":"Once"}}]}"#, Duration::from_millis(900));
        t.feed(r#"data: {"choices":[{"delta":{"content":" upon"}}]}"#, Duration::from_millis(950));
        t.feed(
            r#"data: {"choices":[{"delta":{},"finish_reason":"length"}],"timings":{"prompt_n":1000,"prompt_ms":800.0,"predicted_n":128,"predicted_ms":3200.0}}"#,
            Duration::from_millis(4000),
        );
        t.feed("data: [DONE]", Duration::from_millis(4001));
        let s = t.sample("rt1", "qwen", Duration::from_millis(4100), 1).unwrap();
        assert_eq!(s.source, Source::Engine);
        assert_eq!(s.runtime.as_deref(), Some("rt1"));
        assert_eq!(s.prompt_tps, Some(1250.0));
        assert_eq!(s.gen_tps, Some(40.0));
        assert_eq!(s.gen_tokens, Some(128));
        assert_eq!(s.first_token_ms, Some(900));
    }

    #[test]
    fn a_plain_stream_is_timed_from_the_first_token_to_the_last() {
        let mut t = Tally::default();
        // Reasoning counts as output.
        t.feed(r#"data: {"choices":[{"delta":{"reasoning_content":"hm"}}]}"#, Duration::from_millis(1000));
        for i in 1..=10u64 {
            t.feed(r#"data: {"choices":[{"delta":{"content":"a"}}]}"#, Duration::from_millis(1000 + i * 100));
        }
        t.feed(r#"data: {"choices":[],"usage":{"prompt_tokens":990,"completion_tokens":21}}"#, Duration::from_millis(2001));
        let s = t.sample("rt1", "m", Duration::from_millis(2100), 1).unwrap();
        assert_eq!(s.source, Source::Measured);
        assert_eq!(s.gen_tokens, Some(21));
        assert_eq!(s.prompt_tokens, Some(990));
        // 20 tokens after the first over one second.
        assert_eq!(s.gen_tps, Some(20.0));
        // No prompt rate from the wait: it may hold a load.
        assert_eq!(s.prompt_tps, None);
        assert_eq!(s.first_token_ms, Some(1000));
    }

    #[test]
    fn a_stream_without_text_is_no_sample() {
        let mut t = Tally::default();
        t.feed(": keep-alive", Duration::ZERO);
        t.feed("data: [DONE]", Duration::ZERO);
        assert_eq!(t.sample("r", "m", Duration::ZERO, 0), Err(NO_OUTPUT.into()));
        // One chunk alone has no span to time.
        t.feed(r#"data: {"choices":[{"delta":{"content":"a"}}]}"#, Duration::from_millis(5));
        assert_eq!(t.sample("r", "m", Duration::ZERO, 0).unwrap().gen_tps, None);
    }

    #[test]
    fn the_prompt_is_new_each_run_and_ends_with_the_ask() {
        let a = prompt("one");
        assert!(a.starts_with("Run one."));
        assert_ne!(a, prompt("two"));
        assert!(a.ends_with("stop early."));
        assert!(a.len() > 4000);
        let body: serde_json::Value = serde_json::from_str(&chat_body("m", "n", true)).unwrap();
        assert_eq!(body["stream_options"]["include_usage"], true);
        let body: serde_json::Value = serde_json::from_str(&chat_body("m", "n", false)).unwrap();
        assert!(body.get("stream_options").is_none());
        let body: serde_json::Value = serde_json::from_str(&ollama_body("m", "n")).unwrap();
        assert_eq!(body["options"]["num_predict"], GEN_TOKENS);
        assert!(body.get("keep_alive").is_none());
    }

    fn sample(runtime: Option<&str>, model: &str, at: u64) -> SpeedSample {
        SpeedSample {
            runtime: runtime.map(str::to_string),
            model: model.into(),
            at,
            prompt_tokens: None,
            prompt_tps: None,
            gen_tokens: None,
            gen_tps: None,
            first_token_ms: None,
            load_ms: None,
            total_ms: 0,
            source: Source::Engine,
        }
    }

    #[test]
    fn a_model_keeps_only_its_latest_sample() {
        let mut all = vec![sample(None, "a", 1), sample(Some("r"), "a", 2)];
        keep(&mut all, sample(None, "a", 3));
        assert_eq!(all.iter().map(|s| s.at).collect::<Vec<_>>(), vec![3, 2]);
        for i in 0..(MAX_SAMPLES as u64 + 5) {
            keep(&mut all, sample(None, &format!("m{i}"), 10 + i));
        }
        assert_eq!(all.len(), MAX_SAMPLES);
        assert_eq!(all[0].model, format!("m{}", MAX_SAMPLES + 4));
    }

    #[test]
    fn one_test_at_a_time() {
        let one = Running::claim().unwrap();
        assert_eq!(Running::claim().err(), Some(BUSY.to_string()));
        drop(one);
        assert!(Running::claim().is_ok());
    }

    #[test]
    fn a_runtime_on_a_connected_machine_queues_apart_from_this_computers_port() {
        use crate::services::local_runtime::http_local::{Target, Tunnel};
        let here = Target { addr: "127.0.0.1:8000".to_string(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None };
        let there = Target { tunnel: Some(Tunnel { runtime_id: "rt-abc".to_string(), socket: None }), ..here.clone() };
        assert_eq!(queue_endpoint(&here), "127.0.0.1:8000");
        assert_eq!(queue_endpoint(&there), "runtime:rt-abc");
    }
}
