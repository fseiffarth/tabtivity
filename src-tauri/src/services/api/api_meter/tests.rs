use super::*;
use std::time::Duration;

const MONTH: &str = "2026-10";

#[test]
fn openai_responses_usage_survives_every_stream_split_without_double_counting() {
    let usage = r#"{"input_tokens":1000,"input_tokens_details":{"cached_tokens":800},"output_tokens":300,"output_tokens_details":{"reasoning_tokens":200}}"#;
    let response = format!(r#"{{"model":"gpt-6.1-sol","output":[{{"usage":{{"input_tokens":999999}},"model":"fake"}}],"usage":{usage}}}"#);
    let expected = super::super::api_prices::price_openai("gpt-6.1-sol", &OpenAiUsage { input: 1000, cached: 800, output: 300, ..OpenAiUsage::default() });
    every_split(Provider::OpenAi, Billing::Usage { model: None }, "application/json", response.as_bytes(), &expected);
    let sse = format!("event: response.created\ndata: {{\"response\":{{\"usage\":null}}}}\n\nevent: response.completed\ndata: {{\"response\":{response}}}\n\n");
    every_split(Provider::OpenAi, Billing::Usage { model: None }, "text/event-stream", sse.as_bytes(), &expected);
}

#[test]
fn openai_compaction_and_interrupted_responses_are_budgeted() {
    assert!(billing(Provider::OpenAi, "POST", "/v1/responses/compact").is_some());
    assert!(billing(Provider::OpenAi, "GET", "/v1/models").is_none());
    let mut meter = Meter::new(Provider::OpenAi, Billing::Usage { model: None });
    meter.request(br#"{"model":"gpt-6.1-sol","max_output_tokens":2000,"previous_response_id":"resp_example"}"#);
    assert!(meter.worst_case_billed(MONTH) >= 1_050_000 + 2000);
    meter.answer(200, Some("text/event-stream"));
    meter.feed(b"data: {\"response\":{\"usage\":null}}\n\n");
    let charge = meter.charge(MONTH, cut(1)).unwrap();
    assert_eq!(charge.output, 1000);
    assert!(charge.input > 0);
    meter.answer(401, Some("application/json"));
    assert!(meter.charge(MONTH, cut(1)).is_none());
    // Local function definitions cannot fetch extra input from OpenAI;
    // charging a whole context window for these would block small limits.
    assert!(!names_input_by_reference(Provider::OpenAi, br#"{"tools":[{"type":"function","name":"shell"}]}"#));
    assert!(names_input_by_reference(Provider::OpenAi, br#"{"tools":[{"type":"web_search"}]}"#));
}
fn openai_item(id: &str, kind: &str, extra: &str) -> String {
    format!(r#"{{"id":"{id}","type":"{kind}","status":"completed"{extra}}}"#)
}

/// Hosted-tool items: a web search, a file search, two code interpreter
/// calls in one container, an image — and look-alikes that are not items
/// (nested in a message, escaped in its text).
fn openai_tool_items() -> Vec<String> {
    vec![
        openai_item("ws_1", "web_search_call", r#","action":{"type":"search","query":"x"}"#),
        openai_item("fs_1", "file_search_call", r#","queries":["a"]"#),
        openai_item("ci_1", "code_interpreter_call", r#","container_id":"cntr_1","code":"1""#),
        openai_item("ci_2", "code_interpreter_call", r#","container_id":"cntr_1","code":"2""#),
        openai_item("ig_1", "image_generation_call", r#","result":"AAAA""#),
        openai_item(
            "msg_1",
            "message",
            r#","content":[{"type":"web_search_call","id":"fake"},{"type":"output_text","text":"{\"type\":\"image_generation_call\",\"id\":\"fake2\"}"}]"#,
        ),
    ]
}

fn openai_tool_expected() -> Charge {
    super::super::api_prices::price_openai(
        "gpt-6.1-sol",
        &OpenAiUsage {
            input: 1000,
            cached: 800,
            output: 300,
            web_search_calls: 1,
            file_search_calls: 1,
            containers: 1,
            image_generation_calls: 1,
        },
    )
}

const OPENAI_USAGE: &str = r#""usage":{"input_tokens":1000,"input_tokens_details":{"cached_tokens":800},"output_tokens":300}"#;

#[test]
fn openai_tool_calls_are_charged_once_however_the_stream_repeats_and_splits_them() {
    let items = openai_tool_items();
    let expected = openai_tool_expected();
    assert!(expected.tool_tokens > 0 && expected.usd > 2.5);
    // SSE: each item added, done, then again inside `response.completed`.
    let mut sse = String::new();
    for (i, item) in items.iter().enumerate() {
        sse.push_str(&format!("event: response.output_item.added\ndata: {{\"type\":\"response.output_item.added\",\"output_index\":{i},\"item\":{item}}}\n\n"));
        sse.push_str(&format!("event: response.output_item.done\ndata: {{\"type\":\"response.output_item.done\",\"output_index\":{i},\"item\":{item}}}\n\n"));
    }
    sse.push_str(&format!(
        "event: response.completed\ndata: {{\"type\":\"response.completed\",\"response\":{{\"model\":\"gpt-6.1-sol\",\"output\":[{}],{OPENAI_USAGE}}}}}\n\n",
        items.join(",")
    ));
    every_split(Provider::OpenAi, Billing::Usage { model: None }, "text/event-stream", sse.as_bytes(), &expected);
    // Plain JSON.
    let json = format!(r#"{{"model":"gpt-6.1-sol","output":[{}],{OPENAI_USAGE}}}"#, items.join(","));
    every_split(Provider::OpenAi, Billing::Usage { model: None }, "application/json", json.as_bytes(), &expected);
    // The type after the id, and a line break cutting an item off.
    let late = r#"{"model":"gpt-6.1-sol","output":[{"status":"completed","id":"ws_9","type":"web_search_call"}],"usage":{"input_tokens":1,"output_tokens":1}}"#;
    let m = metered(Provider::OpenAi, Billing::Usage { model: None }, "application/json", &[late.as_bytes()]);
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, 1);
    let mut cut_item = Meter::new(Provider::OpenAi, Billing::Usage { model: None });
    cut_item.answer(200, Some("text/event-stream"));
    cut_item.feed(b"data: {\"item\":{\"id\":\"ws_1\",\"ty\n");
    assert!(cut_item.lost, "an item cut by a line break leaves the count unknown");
}

#[test]
fn openai_tool_items_without_an_id_are_each_counted() {
    let body = r#"{"output":[{"type":"web_search_call"},{"type":"web_search_call"}],"usage":{"input_tokens":1,"output_tokens":1}}"#;
    let m = metered(Provider::OpenAi, Billing::Usage { model: None }, "application/json", &[body.as_bytes()]);
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, 2);
}

#[test]
fn openai_tool_calls_the_body_allows_are_held_before_it_is_sent() {
    let worst = |body: &str| {
        let mut m = Meter::new(Provider::OpenAi, Billing::Usage { model: None });
        m.request(body.as_bytes());
        m.worst_case_billed(MONTH)
    };
    // Code interpreter and image generation also name input by reference
    // (a whole context window held): the same tools with no calls allowed
    // are the base, so only the fees differ. gpt-6.1-sol output is $10
    // per million: a dollar of fees is 100,000 tokens.
    let with = |tools: &str, max: Option<u64>| {
        let max = max.map_or(String::new(), |m| format!(r#""max_tool_calls":{m},"#));
        worst(&format!(r#"{{"model":"gpt-6.1-sol","max_output_tokens":1000,{max}"tools":{tools}}}"#))
    };
    let fees = |tools: &str, max: Option<u64>| with(tools, max) - with(tools, Some(0));
    let code = r#"[{"type":"code_interpreter","container":{"type":"auto"}}]"#;
    let image = r#"[{"type":"image_generation"}]"#;
    assert_eq!(fees(code, None), 192_000);
    assert_eq!(fees(image, None), 4 * 60_000);
    assert_eq!((fees(image, Some(1)), fees(image, Some(7))), (60_000, 420_000));
    // Never more than one container, however many calls are allowed.
    assert_eq!(fees(code, Some(50)), 192_000);
    // The tool's `type` is read wherever it sits, whichever of two it is.
    assert_eq!(fees(r#"[{"name":"f","type":"function","type":"image_generation"}]"#, None), 4 * 60_000);
    // A function tool holds nothing.
    let function = r#"[{"type":"function","name":"f"}]"#;
    assert!(with(function, Some(0)).abs_diff(with(function, None)) < 100, "only the body's few extra bytes differ");
    // A body that is no JSON may hold any of them.
    assert!(worst("not json") >= with(function, None) + 192_000 + 240_000);
    assert_eq!(
        openai_tool_calls(br#"{"tools":[{"type":"web_search_preview"},{"type":"file_search"}]}"#, None),
        ToolCalls { web_search: 10, file_search: 10, containers: 0, images: 0 }
    );
    assert_eq!(openai_tool_calls(br#"{"tools":[{"type":"function"}]}"#, None), ToolCalls::default());
}

#[test]
fn an_openai_answer_cut_off_is_charged_the_tool_calls_its_request_may_have_made() {
    let mut m = Meter::new(Provider::OpenAi, Billing::Usage { model: None });
    m.request(br#"{"model":"gpt-6.1-sol","tools":[{"type":"web_search"}]}"#);
    m.answer(200, Some("text/event-stream"));
    m.feed(b"data: {\"response\":{\"usage\":null}}\n\n");
    assert_eq!(m.charge(MONTH, cut(1)).unwrap().web_searches, WEB_SEARCH_CALLS_ESTIMATE);
    // A settled answer is charged the calls it made, not the ceiling.
    let done = metered(Provider::OpenAi, Billing::Usage { model: None }, "application/json", &[
        br#"{"model":"gpt-6.1-sol","output":[{"id":"ws_1","type":"web_search_call"}],"usage":{"input_tokens":1,"output_tokens":1}}"#,
    ]);
    let mut done = done;
    done.request(br#"{"model":"gpt-6.1-sol","tools":[{"type":"web_search"}]}"#);
    assert_eq!(done.charge(MONTH, DONE).unwrap().web_searches, 1);
}

#[test]
fn openai_requests_the_meter_cannot_see_are_refused() {
    let refusal = |body: &str| openai_refusal(body.as_bytes());
    assert_eq!(refusal(r#"{"model":"gpt-6.1-sol","stream":true}"#), None);
    assert_eq!(refusal("{}"), None);
    assert_eq!(refusal(r#"{"background":false,"service_tier":null,"max_output_tokens":null}"#), None);
    for tier in ["auto", "default", "flex", "FLEX"] {
        assert_eq!(refusal(&format!(r#"{{"service_tier":"{tier}"}}"#)), None, "{tier}");
    }
    for background in ["true", r#""true""#, "1", "{}"] {
        assert_eq!(refusal(&format!(r#"{{"model":"m","background":{background}}}"#)), Some(OpenAiRefusal::Background), "{background}");
    }
    for tier in [r#""priority""#, r#""Priority""#, r#""fast""#, r#""ultrafast""#, r#""scale""#, r#""""#, "1", "true"] {
        assert_eq!(refusal(&format!(r#"{{"service_tier":{tier}}}"#)), Some(OpenAiRefusal::ServiceTier), "{tier}");
    }
    // A body the meter cannot read: not JSON, not an object, trailing bytes,
    // a field repeated (the provider may read the first or the last), a
    // field of the wrong type.
    for body in [
        "",
        "not json",
        "[]",
        "null",
        r#"{"model":"m"} x"#,
        r#"{"background":true,"background":false}"#,
        r#"{"background":false,"background":true}"#,
        r#"{"service_tier":"auto","service_tier":"priority"}"#,
        r#"{"model":"a","model":"b"}"#,
        r#"{"model":3}"#,
        r#"{"max_output_tokens":-1}"#,
        r#"{"max_tool_calls":"many"}"#,
        r#"{"backgr\u006fund":true,"background":false}"#,
    ] {
        assert_eq!(refusal(body), Some(OpenAiRefusal::Unparsable), "{body}");
    }
    assert_eq!(refusal(r#"{"backgr\u006fund":true}"#), Some(OpenAiRefusal::Background));
}

/// A clean end.
const DONE: End = End { complete: true, elapsed: Duration::ZERO };

/// An end that was not clean, `secs` after the send.
fn cut(secs: u64) -> End {
    End { complete: false, elapsed: Duration::from_secs(secs) }
}

fn metered(provider: Provider, billing: Billing, content_type: &str, chunks: &[&[u8]]) -> Meter {
    let mut m = Meter::new(provider, billing);
    m.answer(200, Some(content_type));
    for c in chunks {
        m.feed(c);
    }
    m
}

/// Every way to cut `body` into two and three pieces gives `expect`.
fn every_split(provider: Provider, billing: Billing, content_type: &str, body: &[u8], expect: &Charge) {
    for i in 0..=body.len() {
        let m = metered(provider, billing.clone(), content_type, &[&body[..i], &body[i..]]);
        assert_eq!(m.charge(MONTH, DONE).as_ref(), Some(expect), "split at {i}");
    }
    for i in (0..body.len()).step_by(7) {
        for j in (i..body.len()).step_by(11) {
            let m = metered(provider, billing.clone(), content_type, &[&body[..i], &body[i..j], &body[j..]]);
            assert_eq!(m.charge(MONTH, DONE).as_ref(), Some(expect), "split at {i}/{j}");
        }
    }
    // Byte by byte.
    let mut m = Meter::new(provider, billing);
    m.answer(200, Some(content_type));
    for b in body {
        m.feed(std::slice::from_ref(b));
    }
    assert_eq!(m.charge(MONTH, DONE).as_ref(), Some(expect), "byte by byte");
}

const ANTHROPIC_SSE: &str = concat!(
    "event: message_start\r\n",
    "data: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\",\"type\":\"message\",\"role\":\"assistant\",",
    "\"model\":\"claude-opus-5-5\",\"content\":[],\"stop_reason\":null,",
    "\"usage\":{\"input_tokens\":1000,\"cache_creation_input_tokens\":2000,\"cache_read_input_tokens\":3000,",
    "\"cache_creation\":{\"ephemeral_5m_input_tokens\":2000,\"ephemeral_1h_input_tokens\":0},\"output_tokens\":1}}}\r\n\r\n",
    "event: content_block_start\n",
    "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"t\",\"name\":\"x\",\"input\":{}}}\n\n",
    "event: content_block_delta\n",
    // A fake usage inside the tool input (a string here) and inside text.
    "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",",
    "\"partial_json\":\"{\\\"usage\\\":{\\\"output_tokens\\\":1}}\"}}\n\n",
    "event: ping\ndata: {\"type\": \"ping\"}\n\n",
    "event: message_delta\n",
    "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":500,",
    "\"server_tool_use\":{\"web_search_requests\":2}}}\n\n",
    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
);

fn anthropic_expected() -> Charge {
    let usage = AnthropicUsage {
        input_tokens: 1000,
        output_tokens: 500,
        cache_creation_input_tokens: 2000,
        cache_read_input_tokens: 3000,
        cache_5m: Some(2000),
        cache_1h: Some(0),
        web_search_requests: 2,
        ..Default::default()
    };
    super::super::api_prices::price_anthropic("claude-opus-5-5", &usage)
}

#[test]
fn anthropic_sse_usage_is_read_through_any_chunk_boundary() {
    let expect = anthropic_expected();
    assert_eq!(expect.output, 500, "message_delta's cumulative total, not 1 + 500");
    assert!(expect.known);
    every_split(Provider::Anthropic, Billing::Usage { model: None }, "text/event-stream; charset=utf-8", ANTHROPIC_SSE.as_bytes(), &expect);
}

#[test]
fn anthropic_json_usage_ignores_usage_keys_inside_content() {
    let body = concat!(
        "{\"id\":\"msg_1\",\"type\":\"message\",\"model\":\"claude-haiku-4-5-20251001\",",
        "\"content\":[{\"type\":\"tool_use\",\"id\":\"t\",\"name\":\"x\",\"input\":{\"usage\":{\"input_tokens\":1},",
        "\"model\":\"claude-cheap\"}},{\"type\":\"text\",\"text\":\"a \\\"usage\\\": {} b\"}],",
        "\"usage\":{\"input_tokens\":2000000,\"output_tokens\":1000000}}"
    );
    let expect = super::super::api_prices::price_anthropic(
        "claude-haiku-4-5-20251001",
        &AnthropicUsage { input_tokens: 2_000_000, output_tokens: 1_000_000, ..Default::default() },
    );
    assert!((expect.usd - 7.0).abs() < 1e-9);
    every_split(Provider::Anthropic, Billing::Usage { model: None }, "application/json", body.as_bytes(), &expect);
}

#[test]
fn an_answer_that_broke_off_is_charged_what_it_reported() {
    let at = ANTHROPIC_SSE.find("event: message_delta").unwrap();
    let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "text/event-stream", &[&ANTHROPIC_SSE.as_bytes()[..at]]);
    let c = m.charge(MONTH, cut(0)).unwrap();
    assert_eq!((c.input, c.output, c.cache_read), (1000, 1, 3000));
    // Even a body that ended "cleanly" without its final count is not
    // settled by `message_start`'s placeholder output.
    let c = m.charge(MONTH, End { complete: true, elapsed: Duration::from_secs(10) }).unwrap();
    assert_eq!((c.input, c.output), (1000, 3000));
    // An error answer reports nothing.
    let mut m = Meter::new(Provider::Anthropic, Billing::Usage { model: None });
    m.answer(429, Some("application/json"));
    m.feed(br#"{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}"#);
    assert_eq!(m.charge(MONTH, DONE), None);
}

const GEMINI_SSE: &str = concat!(
    "data: {\"candidates\": [{\"content\": {\"parts\": [{\"functionCall\": {\"name\": \"f\", \"args\": ",
    "{\"usageMetadata\": {\"promptTokenCount\": 1}}}}],\"role\": \"model\"}}],",
    "\"usageMetadata\": {\"promptTokenCount\": 300000,\"candidatesTokenCount\": 10,\"totalTokenCount\": 300010,",
    "\"promptTokensDetails\": [{\"modality\": \"TEXT\",\"tokenCount\": 300000}]},",
    "\"modelVersion\": \"gemini-2.5-pro\",\"responseId\": \"r1\"}\r\n\r\n",
    "data: {\"candidates\": [{\"content\": {\"parts\": [{\"text\": \"more\"}],\"role\": \"model\"}}],",
    "\"usageMetadata\": {\"promptTokenCount\": 300000,\"candidatesTokenCount\": 40,\"cachedContentTokenCount\": 100000,",
    "\"thoughtsTokenCount\": 60,\"totalTokenCount\": 300100},",
    "\"modelVersion\": \"gemini-2.5-pro\",\"responseId\": \"r1\"}\r\n\r\n",
);

fn gemini_expected() -> Charge {
    let usage = GeminiUsage {
        prompt_token_count: 300_000,
        candidates_token_count: 40,
        cached_content_token_count: 100_000,
        thoughts_token_count: 60,
        ..Default::default()
    };
    super::super::api_prices::price_gemini("gemini-2.5-pro", &usage, MONTH)
}

#[test]
fn gemini_cumulative_usage_is_not_counted_twice() {
    let expect = gemini_expected();
    assert_eq!((expect.input, expect.output, expect.cache_read), (200_000, 100, 100_000));
    let billing = Billing::Usage { model: Some("gemini-cheap-hint".into()) };
    every_split(Provider::Gemini, billing, "text/event-stream", GEMINI_SSE.as_bytes(), &expect);
}

#[test]
fn gemini_json_array_streams_and_single_answers_are_read_too() {
    let events: Vec<&str> = GEMINI_SSE.split("\r\n\r\n").filter(|e| !e.is_empty()).map(|e| e.trim_start_matches("data: ")).collect();
    // Pretty-printed array, as a plain `streamGenerateContent` sends it.
    let array = format!("[{},\r\n{}\n]", events[0], events[1]).replace(", ", ",\n  ");
    let expect = gemini_expected();
    every_split(Provider::Gemini, Billing::Usage { model: None }, "application/json; charset=UTF-8", array.as_bytes(), &expect);
    // `generateContent`: one object.
    let m = metered(Provider::Gemini, Billing::Usage { model: None }, "application/json", &[events[1].as_bytes()]);
    assert_eq!(m.charge(MONTH, DONE), Some(expect));
}

#[test]
fn gemini_model_comes_from_the_answer_else_the_path() {
    let body = br#"{"usageMetadata":{"promptTokenCount":1000000}}"#;
    let m = metered(Provider::Gemini, Billing::Usage { model: Some("gemini-2.5-flash".into()) }, "application/json", &[body]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!(c.model, "gemini-2.5-flash");
    assert!((c.usd - 0.30).abs() < 1e-9);
}

const CHAT_USAGE: &str = r#""usage":{"prompt_tokens":1000,"completion_tokens":300,"total_tokens":1300,"prompt_tokens_details":{"cached_tokens":800},"completion_tokens_details":{"reasoning_tokens":200}}"#;

fn custom() -> Provider {
    Provider::Custom(3)
}

fn custom_expected() -> Charge {
    super::super::api_prices::price_custom("stub-model", &OpenAiUsage { input: 1000, cached: 800, output: 300, ..OpenAiUsage::default() })
}

#[test]
fn a_custom_endpoints_chat_completions_usage_is_read_through_any_split_and_never_priced() {
    let expect = custom_expected();
    assert_eq!((expect.input, expect.cache_read, expect.output), (200, 800, 300), "prompt_tokens includes the cached ones");
    assert!(!expect.known && expect.usd == 0.0, "no price table for a custom endpoint");
    assert_eq!(expect.billed(), 200 + 300 + 80, "cache reads at a tenth, as every billed token");
    // A streamed answer: `usage: null` until the last chunk, a fake usage
    // inside a text delta, `[DONE]` after.
    let first = r#"data: {"id":"c","object":"chat.completion.chunk","model":"stub-model","choices":[{"index":0,"delta":{"content":"a \"usage\": {\"completion_tokens\": 99999}"}}],"usage":null}"#;
    let last = format!(r#"data: {{"id":"c","model":"stub-model","choices":[],{CHAT_USAGE}}}"#);
    let sse = format!("{first}\n\n{last}\n\ndata: [DONE]\n\n");
    every_split(custom(), Billing::Usage { model: None }, "text/event-stream", sse.as_bytes(), &expect);
    // A whole answer, with a usage look-alike inside a tool call's arguments.
    let json = format!(
        r#"{{"id":"c","object":"chat.completion","model":"stub-model","choices":[{{"message":{{"role":"assistant","tool_calls":[{{"function":{{"arguments":"{{\"usage\":{{\"prompt_tokens\":1}}}}"}}}}]}}}}],{CHAT_USAGE}}}"#
    );
    every_split(custom(), Billing::Usage { model: None }, "application/json", json.as_bytes(), &expect);
    // Usage numbers repeated cumulatively by every chunk count once.
    let twice = format!("data: {{\"model\":\"stub-model\",{CHAT_USAGE}}}\n\ndata: {{\"model\":\"stub-model\",{CHAT_USAGE}}}\n\n");
    every_split(custom(), Billing::Usage { model: None }, "text/event-stream", twice.as_bytes(), &expect);
}

#[test]
fn a_custom_answer_without_its_usage_is_charged_an_estimate_and_an_error_nothing() {
    let first = br#"data: {"id":"c","model":"stub-model","choices":[{"delta":{"content":"a"}}],"usage":null}"#;
    let body = br#"{"model":"stub-model","max_tokens":500,"max_completion_tokens":400,"stream":true,"messages":[{"role":"user","content":"hello"}]}"#;
    let mut m = Meter::new(custom(), Billing::Usage { model: None });
    m.request(body);
    m.answer(200, Some("text/event-stream"));
    m.feed(first);
    m.feed(b"\n\n");
    // The stream broke off two seconds in: output at the assumed rate,
    // capped by the larger of the body's two limits; input from the body.
    let c = m.charge(MONTH, cut(2)).unwrap();
    assert_eq!(c.output, 500);
    assert_eq!(c.input, (body.len() as u64).div_ceil(3));
    assert_eq!(c.model, "stub-model");
    assert_eq!(c.usd, 0.0);
    let c = m.charge(MONTH, cut(0)).unwrap();
    assert_eq!(c.output, 0, "nothing generated yet by the clock");
    // A non-streamed answer that reports no usage at all is not free.
    let mut m = Meter::new(custom(), Billing::Usage { model: None });
    m.request(br#"{"model":"m"}"#);
    m.answer(200, Some("application/json"));
    m.feed(br#"{"model":"m","choices":[]}"#);
    assert!(m.charge(MONTH, DONE).is_some_and(|c| c.input > 0));
    // An error answer costs nothing.
    let mut m = Meter::new(custom(), Billing::Usage { model: None });
    m.request(br#"{"model":"m"}"#);
    m.answer(429, Some("application/json"));
    m.feed(br#"{"error":{"message":"slow down"}}"#);
    assert_eq!(m.charge(MONTH, DONE), None);
}

#[test]
fn a_custom_requests_worst_case_is_its_output_cap_plus_its_bodys_input() {
    let worst = |body: &[u8]| {
        let mut m = Meter::new(custom(), Billing::Usage { model: None });
        m.request(body);
        m.worst_case_billed(MONTH)
    };
    let input = |body: &[u8]| (body.len() as u64).div_ceil(3);
    let capped = br#"{"model":"m","max_tokens":100,"max_completion_tokens":700}"#;
    assert_eq!(worst(capped), input(capped) + 700, "the larger of the two caps");
    let only_old = br#"{"model":"m","max_tokens":123}"#;
    assert_eq!(worst(only_old), input(only_old) + 123);
    let uncapped = br#"{"model":"m","messages":[]}"#;
    assert_eq!(worst(uncapped), input(uncapped) + CUSTOM_MAX_OUTPUT);
    // An unreadable body (refused before this in the proxy) still gets the default.
    assert_eq!(worst(b"not json"), input(b"not json") + CUSTOM_MAX_OUTPUT);
}

#[test]
fn a_custom_request_asking_for_several_answers_holds_the_cost_of_each() {
    let worst = |body: &[u8]| {
        let mut m = Meter::new(custom(), Billing::Usage { model: None });
        m.request(body);
        m.worst_case_billed(MONTH)
    };
    let input = |body: &[u8]| (body.len() as u64).div_ceil(3);
    let three = br#"{"model":"m","max_tokens":100,"n":3}"#;
    assert_eq!(worst(three), input(three) + 300, "every choice may use the whole cap");
    let uncapped = br#"{"model":"m","n":4}"#;
    assert_eq!(worst(uncapped), input(uncapped) + 4 * CUSTOM_MAX_OUTPUT);
    let zero = br#"{"model":"m","max_tokens":100,"n":0,"x":null}"#;
    assert_eq!(worst(zero), input(zero) + 100, "n 0 or null is one answer");
    let huge = br#"{"model":"m","max_tokens":100,"n":18446744073709551615}"#;
    assert!(worst(huge) > 1 << 60, "a count past any limit saturates, never wraps");
    // The elapsed-time estimate of a cut-off stream scales with them too.
    let body = br#"{"model":"m","max_tokens":5000,"n":2,"stream":true}"#;
    let mut m = Meter::new(custom(), Billing::Usage { model: None });
    m.request(body);
    m.answer(200, Some("text/event-stream"));
    assert_eq!(m.charge(MONTH, cut(2)).unwrap().output, 4_000);
    // A count that is not a whole number is not a request the meter reads.
    assert_eq!(custom_refusal(br#"{"n":"2"}"#), Some(CustomRefusal::Unparsable));
    assert_eq!(custom_refusal(br#"{"n":2.5}"#), Some(CustomRefusal::Unparsable));
    assert_eq!(custom_refusal(br#"{"n":2,"n":1}"#), Some(CustomRefusal::Unparsable));
    assert_eq!(custom_refusal(br#"{"n":null}"#), None);
}

#[test]
fn a_custom_request_the_meter_cannot_read_is_refused() {
    let ok = |body: &str| custom_refusal(body.as_bytes());
    assert_eq!(ok(r#"{"model":"m","messages":[]}"#), None);
    assert_eq!(ok("{}"), None);
    assert_eq!(ok(r#"{"stream":false}"#), None);
    assert_eq!(ok(r#"{"stream":true,"stream_options":{"include_usage":true}}"#), None);
    assert_eq!(ok(r#"{"stream":true,"stream_options":{"include_usage":true,"other":1}}"#), None);
    for body in [
        r#"{"stream":true}"#,
        r#"{"stream":true,"stream_options":{}}"#,
        r#"{"stream":true,"stream_options":null}"#,
        r#"{"stream":true,"stream_options":{"include_usage":false}}"#,
    ] {
        assert_eq!(ok(body), Some(CustomRefusal::StreamWithoutUsage), "{body}");
    }
    // Not one object, trailing bytes, a repeated or mistyped field (the
    // endpoint may read the first or the last), an escaped repeat.
    for body in [
        "",
        "not json",
        "[]",
        "null",
        r#"{"model":"m"} x"#,
        r#"{"stream":true,"stream":false,"stream_options":{"include_usage":true}}"#,
        r#"{"stream":false,"stream":true}"#,
        r#"{"stream":"true"}"#,
        r#"{"stream":1}"#,
        r#"{"max_tokens":-1}"#,
        r#"{"model":3}"#,
        r#"{"stream":true,"stream":false}"#,
        r#"{"stream":true,"stream_options":{"include_usage":true,"include_usage":false}}"#,
    ] {
        assert_eq!(ok(body), Some(CustomRefusal::Unparsable), "{body}");
    }
}

#[test]
fn only_chat_completions_cost_money_on_a_custom_endpoint() {
    assert_eq!(billing(custom(), "POST", "/chat/completions"), Some(Billing::Usage { model: None }));
    for (method, path) in [("GET", "/chat/completions"), ("GET", "/models"), ("POST", "/models"), ("POST", "/v1/chat/completions"), ("POST", "/embeddings")] {
        assert_eq!(billing(custom(), method, path), None, "{method} {path}");
    }
}

#[test]
fn billing_names_only_requests_that_cost_money() {
    assert_eq!(billing(Provider::Anthropic, "POST", "/v1/messages"), Some(Billing::Usage { model: None }));
    assert_eq!(billing(Provider::Anthropic, "POST", "/v1/messages/count_tokens"), None);
    assert_eq!(billing(Provider::Anthropic, "GET", "/v1/models"), None);
    assert_eq!(
        billing(Provider::Gemini, "POST", "/v1beta/models/gemini-2.5-pro:streamGenerateContent"),
        Some(Billing::Usage { model: Some("gemini-2.5-pro".into()) })
    );
    assert_eq!(billing(Provider::Gemini, "POST", "/v1beta/models/gemini-2.5-pro:countTokens"), None);
    assert_eq!(billing(Provider::Gemini, "GET", "/v1beta/models/gemini-2.5-pro"), None);
    assert!(matches!(
        billing(Provider::Gemini, "POST", "/v1/models/gemini-embedding-2:embedContent"),
        Some(Billing::Embedding { .. })
    ));
}

#[test]
fn an_embedding_is_estimated_from_its_body_unless_usage_arrives() {
    let mut m = Meter::new(Provider::Gemini, billing(Provider::Gemini, "POST", "/v1/models/gemini-embedding-2:embedContent").unwrap());
    m.request(&vec![b' '; 3_000_000]);
    m.answer(200, Some("application/json"));
    m.feed(br#"{"embedding":{"values":[0.1,0.2]}}"#);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!(c.input, 1_000_000);
    assert!((c.usd - 0.20).abs() < 1e-9);
    // A refused embedding costs nothing.
    let mut m = Meter::new(Provider::Gemini, billing(Provider::Gemini, "POST", "/v1/models/x:embedContent").unwrap());
    m.request(&vec![b' '; 3_000_000]);
    m.answer(400, Some("application/json"));
    assert_eq!(m.charge(MONTH, DONE), None);
}

#[test]
fn memory_stays_bounded_on_long_and_deep_answers() {
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: None });
    m.answer(200, Some("application/json"));
    // A 4 MiB inline image, a usage object too large to be one, and deep
    // nesting before the real usage.
    m.feed(b"{\"candidates\":[{\"content\":{\"parts\":[{\"inlineData\":{\"data\":\"");
    for _ in 0..64 {
        m.feed(&[b'A'; 65536]);
    }
    m.feed(b"\"}}]}}],\"x\":");
    m.feed(&b"[".repeat(200));
    m.feed(&b"]".repeat(200));
    assert!(m.scanner.string.len() <= MAX_STRING);
    assert!(m.scanner.stack.len() <= MAX_DEPTH);
    m.feed(br#","usageMetadata":{"promptTokenCount":1000000,"candidatesTokenCount":0},"modelVersion":"gemini-2.5-flash"}"#);
    let c = m.charge(MONTH, DONE).unwrap();
    assert!((c.usd - 0.30).abs() < 1e-9);
    let mut m = Meter::new(Provider::Anthropic, Billing::Usage { model: None });
    m.answer(200, Some("application/json"));
    m.feed(b"{\"usage\":{\"pad\":\"");
    m.feed(&vec![b'x'; MAX_CAPTURE * 2]);
    m.feed(b"\",\"input_tokens\":5}}");
    assert!(m.scanner.capture.is_none());
    assert_eq!(m.charge(MONTH, DONE), None, "an oversized usage object is not read");
}

#[test]
fn a_broken_sse_line_does_not_confuse_the_next() {
    let body = concat!(
        "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":\n",
        "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":1000000}}\n\n",
    );
    let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "text/event-stream", &[body.as_bytes()]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!((c.input, c.output), (0, 1_000_000));
    // The model never arrived: priced (and flagged) as unknown.
    assert!(!c.known);
    assert!((c.usd - 50.0).abs() < 1e-9);
}

// ---- adversarial answers and early ends (C3 review) -------------------

fn anthropic_meter(request: &str) -> Meter {
    let mut m = Meter::new(Provider::Anthropic, Billing::Usage { model: None });
    m.request(request.as_bytes());
    m
}

#[test]
fn hanging_up_before_the_final_count_is_charged_by_time_up_to_max_tokens() {
    let start = ANTHROPIC_SSE.find("event: content_block_start").unwrap();
    let mut m = anthropic_meter(r#"{"model":"claude-opus-5-5","max_tokens":8000,"stream":true}"#);
    m.answer(200, Some("text/event-stream"));
    m.feed(&ANTHROPIC_SSE.as_bytes()[..start]);
    // 10 s at the bound: 3,000 output tokens, more than reported.
    let c = m.charge(MONTH, cut(10)).unwrap();
    assert_eq!((c.input, c.output), (1000, 10 * ANTHROPIC_TOKENS_PER_SEC));
    // Never past the request's own `max_tokens`.
    assert_eq!(m.charge(MONTH, cut(3600)).unwrap().output, 8000);
    // The same stream through to `message_delta` costs what it says.
    let mut m = anthropic_meter(r#"{"model":"claude-opus-5-5","max_tokens":8000}"#);
    m.answer(200, Some("text/event-stream"));
    m.feed(ANTHROPIC_SSE.as_bytes());
    assert_eq!(m.charge(MONTH, cut(3600)).unwrap().output, 500, "a final count is not estimated over");
}

#[test]
fn a_request_the_client_left_before_its_answer_began_is_charged() {
    // No status ever arrived (a non-streaming turn, or the wait for the
    // first byte): input from the body, output by time, priced as the
    // request's model in its requested speed.
    let body = format!(r#"{{"model":"claude-haiku-4-5","max_tokens":64000,"speed":"fast","messages":[{{"role":"user","content":"{}"}}]}}"#, "x".repeat(2_000_000));
    let m = anthropic_meter(&body);
    let c = m.charge(MONTH, cut(20)).unwrap();
    assert_eq!(c.model, "claude-haiku-4-5");
    assert_eq!(c.input, (body.len() as u64).div_ceil(3));
    assert_eq!(c.output, 20 * ANTHROPIC_TOKENS_PER_SEC);
    let plain = super::super::api_prices::price_anthropic(
        "claude-haiku-4-5",
        &AnthropicUsage { input_tokens: c.input, output_tokens: c.output, ..Default::default() },
    );
    assert!((c.usd - plain.usd * 2.0).abs() < 1e-9, "fast mode from the request");
    // A body too large for any context window is capped at one.
    let m = anthropic_meter(&"x".repeat(30_000_000));
    assert_eq!(m.charge(MONTH, cut(0)).unwrap().input, ANTHROPIC_MAX_INPUT);
    // An answer that never began and a body that names no model: the
    // highest rate.
    assert!(!m.charge(MONTH, cut(0)).unwrap().known);
}

#[test]
fn a_body_that_repeats_max_tokens_gets_the_largest_cap() {
    let m = anthropic_meter(r#"{"max_tokens":10,"max_tokens":128000,"model":"claude-opus-5-5"}"#);
    assert_eq!(m.request.max_output, None);
    assert_eq!(m.charge(MONTH, cut(3600)).unwrap().output, ANTHROPIC_MAX_OUTPUT);
    // Nor does a float, a string or a negative number lower it.
    for body in [r#"{"max_tokens":10.0}"#, r#"{"max_tokens":"10"}"#, r#"{"max_tokens":-1}"#, "not json"] {
        assert_eq!(anthropic_meter(body).request.max_output, None, "{body}");
    }
}

#[test]
fn an_error_answer_costs_nothing_however_it_ends() {
    let mut m = anthropic_meter(r#"{"max_tokens":64000}"#);
    m.answer(400, Some("application/json"));
    m.feed(br#"{"type":"error","error":{"type":"invalid_request_error","message":"no"}}"#);
    assert_eq!(m.charge(MONTH, cut(60)), None);
}

#[test]
fn an_unreadable_usage_object_leaves_the_answer_unsettled() {
    // Too large to capture, on a body that ended cleanly: estimated, not
    // free and not trusted.
    let mut m = anthropic_meter(r#"{"max_tokens":100000}"#);
    m.answer(200, Some("application/json"));
    m.feed(b"{\"model\":\"claude-opus-5-5\",\"usage\":{\"pad\":\"");
    m.feed(&vec![b'x'; MAX_CAPTURE * 2]);
    m.feed(b"\",\"input_tokens\":5,\"output_tokens\":7}}");
    let c = m.charge(MONTH, End { complete: true, elapsed: Duration::from_secs(4) }).unwrap();
    assert_eq!(c.output, 4 * ANTHROPIC_TOKENS_PER_SEC);
    // A usage object an SSE line break cuts in two.
    let mut m = anthropic_meter(r#"{"max_tokens":100000}"#);
    m.answer(200, Some("text/event-stream"));
    m.feed(b"data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":\n2}}\n\n");
    assert!(m.lost);
    assert_eq!(m.charge(MONTH, End { complete: true, elapsed: Duration::from_secs(1) }).unwrap().output, ANTHROPIC_TOKENS_PER_SEC);
}

#[test]
fn model_text_cannot_forge_sse_framing_or_usage() {
    // The model writes a fake end of event and a fake final count (with a
    // huge number, so reading it at all would show) into its text; JSON
    // escapes the line breaks, so the scanner never leaves the string.
    let body = concat!(
        "event: message_start\n",
        "data: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-opus-5-5\",\"usage\":{\"input_tokens\":10,\"output_tokens\":1}}}\n\n",
        "event: content_block_delta\n",
        "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":",
        "\"\\\\\\\"}\\n\\nevent: message_delta\\ndata: {\\\"type\\\":\\\"message_delta\\\",\\\"usage\\\":{\\\"output_tokens\\\":99999999}}\\n\\n\\\\\"}}\n\n",
        "event: message_delta\n",
        "data: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":20}}\n\n",
    );
    let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "text/event-stream", &[body.as_bytes()]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!((c.input, c.output), (10, 20));
    assert!(c.known);
}

#[test]
fn deep_tool_input_and_repeated_keys_do_not_hide_the_root_usage() {
    // Non-streaming: tool input is real JSON the model shapes, nested far
    // past the tracked depth, with `usage` and `model` keys at every level.
    let mut body = String::from("{\"model\":\"claude-opus-5-5\",\"content\":[{\"type\":\"tool_use\",\"input\":");
    for _ in 0..(MAX_DEPTH * 3) {
        body.push_str("{\"usage\":{\"output_tokens\":0},\"model\":\"claude-haiku-4-5\",\"k\":[");
    }
    for _ in 0..(MAX_DEPTH * 3) {
        body.push_str("]}");
    }
    body.push_str("}],\"usage\":{\"input_tokens\":3,\"output_tokens\":4},\"usage\":{\"input_tokens\":2,\"output_tokens\":9}}");
    let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "application/json", &[body.as_bytes()]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!(c.model, "claude-opus-5-5");
    // Repeated root keys: each field's largest value.
    assert_eq!((c.input, c.output), (3, 9));
}

#[test]
fn two_models_in_one_answer_price_it_at_the_dearer() {
    // A server-side fallback: the answer starts on one model, ends on another.
    let body = concat!(
        "data: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-fable-5-1\",\"usage\":{\"input_tokens\":1000000,\"output_tokens\":1}}}\n\n",
        "data: {\"type\":\"message_delta\",\"model\":\"claude-opus-4-8\",\"usage\":{\"output_tokens\":1000000}}\n\n",
    );
    let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "text/event-stream", &[body.as_bytes()]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!(c.model, "claude-fable-5-1");
    assert!((c.usd - 60.0).abs() < 1e-9);
}

#[test]
fn gemini_hung_up_on_during_silent_thinking_is_charged() {
    // `alt=sse`, nothing arrived yet (thinking streams no chunk).
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: Some("gemini-2.5-pro".into()) });
    m.request(&[b' '; 30_000]);
    m.answer(200, Some("text/event-stream"));
    let c = m.charge(MONTH, cut(30)).unwrap();
    assert_eq!((c.input, c.output), (10_000, 30 * GEMINI_TOKENS_PER_SEC));
    assert!(c.known);
    // A stream cut after chunks: what they reported, the output at least
    // the time bound, thinking counted within it.
    let first = GEMINI_SSE.find("\r\n\r\n").unwrap();
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: None });
    m.answer(200, Some("text/event-stream"));
    m.feed(&GEMINI_SSE.as_bytes()[..first + 4]);
    let c = m.charge(MONTH, cut(1)).unwrap();
    assert_eq!((c.input, c.output), (300_000, GEMINI_TOKENS_PER_SEC));
    assert_eq!(m.charge(MONTH, cut(3600)).unwrap().output, GEMINI_MAX_OUTPUT);
}

#[test]
fn escaped_or_overlong_model_ids_are_not_taken() {
    let long = "m".repeat(MAX_STRING + 1);
    for model in ["claude-haiku-4-\\u0035", long.as_str()] {
        let body = format!(r#"{{"model":"{model}","usage":{{"input_tokens":1000000}}}}"#);
        let m = metered(Provider::Anthropic, Billing::Usage { model: None }, "application/json", &[body.as_bytes()]);
        let c = m.charge(MONTH, DONE).unwrap();
        assert!(!c.known, "{model}");
        assert!((c.usd - 10.0).abs() < 1e-9, "{model}");
    }
}

// ---- Gemini Search grounding (gap 8) ----------------------------------

fn grounded(model: &str, queries: u64) -> Charge {
    let usage = GeminiUsage {
        prompt_token_count: 1000,
        candidates_token_count: 100,
        search_queries: queries,
        grounded: true,
        ..Default::default()
    };
    super::super::api_prices::price_gemini(model, &usage, MONTH)
}

/// A `generateContent` answer whose model ran two searches, with decoy
/// grounding keys in a function call's arguments and in the text.
const GEMINI_GROUNDED: &str = concat!(
    "{\"candidates\": [{\"content\": {\"parts\": [",
    "{\"functionCall\": {\"name\": \"f\", \"args\": {\"groundingMetadata\": {\"webSearchQueries\": [\"x\", \"y\", \"z\"]}}}},",
    "{\"text\": \"\\\"groundingMetadata\\\": {\\\"webSearchQueries\\\": [\\\"t\\\"]}\"}],\"role\": \"model\"},",
    "\"groundingMetadata\": {\"webSearchQueries\": [\"weather bonn\", \"weather \\\"cologne\\\"\"],",
    "\"searchEntryPoint\": {\"renderedContent\": \"<div>[\\\"q\\\"]</div>\"},",
    "\"groundingChunks\": [{\"web\": {\"uri\": \"https://example.com/\", \"title\": \"t\"}}]}}],",
    "\"usageMetadata\": {\"promptTokenCount\": 1000, \"candidatesTokenCount\": 100},",
    "\"modelVersion\": \"gemini-3.5-flash\"}"
);

#[test]
fn gemini_grounding_queries_in_a_plain_answer_are_charged() {
    let expect = grounded("gemini-3.5-flash", 2);
    assert_eq!(expect.web_searches, 2);
    assert!((expect.usd - (1000.0 * 1.50 + 100.0 * 9.0) / 1e6 - 2.0 * 0.014).abs() < 1e-12, "{}", expect.usd);
    every_split(Provider::Gemini, Billing::Usage { model: None }, "application/json", GEMINI_GROUNDED.as_bytes(), &expect);
    // A grounding object at the response's root is not a candidate's.
    let body = br#"{"groundingMetadata":{"webSearchQueries":["a"]},"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":100},"modelVersion":"gemini-3.5-flash"}"#;
    let m = metered(Provider::Gemini, Billing::Usage { model: None }, "application/json", &[body]);
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, 0);
}

#[test]
fn gemini_grounding_queries_in_a_stream_are_counted_once_each() {
    // Chunk 2 lists two queries; chunk 3 repeats them and adds a third;
    // a second candidate ran one of the same queries.
    let body = concat!(
        "data: {\"candidates\": [{\"content\": {\"parts\": [{\"text\": \"It\"}],\"role\": \"model\"},\"index\": 0}],",
        "\"usageMetadata\": {\"promptTokenCount\": 1000},\"modelVersion\": \"gemini-3.5-flash\"}\r\n\r\n",
        "data: {\"candidates\": [{\"content\": {\"parts\": [{\"text\": \" rains\"}],\"role\": \"model\"},\"index\": 0,",
        "\"groundingMetadata\": {\"webSearchQueries\": [\"rain bonn\", \"rain cologne\"]}}],",
        "\"usageMetadata\": {\"promptTokenCount\": 1000, \"candidatesTokenCount\": 50},\"modelVersion\": \"gemini-3.5-flash\"}\r\n\r\n",
        "data: {\"candidates\": [{\"content\": {\"parts\": [{\"text\": \".\"}],\"role\": \"model\"},\"index\": 0,",
        "\"groundingMetadata\": {\"webSearchQueries\": [\"rain bonn\", \"rain cologne\", \"rain aachen\"]}},",
        "{\"index\": 1, \"groundingMetadata\": {\"webSearchQueries\": [\"rain bonn\"]}}],",
        "\"usageMetadata\": {\"promptTokenCount\": 1000, \"candidatesTokenCount\": 100},\"modelVersion\": \"gemini-3.5-flash\"}\r\n\r\n",
    );
    let expect = grounded("gemini-3.5-flash", 4);
    every_split(Provider::Gemini, Billing::Usage { model: None }, "text/event-stream", body.as_bytes(), &expect);
    // One response naming a query twice ran it twice.
    let body = br#"{"candidates":[{"groundingMetadata":{"webSearchQueries":["a","a","b"]}}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":100},"modelVersion":"gemini-3.5-flash"}"#;
    let m = metered(Provider::Gemini, Billing::Usage { model: None }, "application/json", &[body]);
    assert_eq!(m.charge(MONTH, DONE), Some(grounded("gemini-3.5-flash", 3)));
    // Grounding metadata without queries (Maps) is one grounded prompt.
    let body = br#"{"candidates":[{"groundingMetadata":{"groundingChunks":[{"maps":{"title":"x"}}]}}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":100},"modelVersion":"gemini-2.5-flash"}"#;
    let m = metered(Provider::Gemini, Billing::Usage { model: None }, "application/json", &[body]);
    let c = m.charge(MONTH, DONE).unwrap();
    assert_eq!(c, grounded("gemini-2.5-flash", 0));
    assert_eq!(c.web_searches, 1);
    // Past the distinct-query bound every further query still counts.
    let many: Vec<String> = (0..MAX_DISTINCT_QUERIES + 10).map(|i| format!("\"q{i}\"")).collect();
    let body = format!(
        r#"{{"candidates":[{{"groundingMetadata":{{"webSearchQueries":[{}]}}}}],"modelVersion":"gemini-3.5-flash"}}"#,
        many.join(",")
    );
    let m = metered(Provider::Gemini, Billing::Usage { model: None }, "application/json", &[body.as_bytes()]);
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, (MAX_DISTINCT_QUERIES + 10) as u64);
}

fn gemini_meter(body: &str) -> Meter {
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: Some("gemini-3.5-flash".into()) });
    m.request(body.as_bytes());
    m.answer(200, Some("text/event-stream"));
    m
}

#[test]
fn a_cut_off_answer_that_may_have_grounded_is_charged_the_estimate() {
    let first = concat!(
        "data: {\"candidates\": [{\"content\": {\"parts\": [{\"text\": \"It\"}]},",
        "\"groundingMetadata\": {\"webSearchQueries\": [\"a\"]}}],",
        "\"usageMetadata\": {\"promptTokenCount\": 1000},\"modelVersion\": \"gemini-3.5-flash\"}\n\n",
    );
    let mut m = gemini_meter(r#"{"contents":[],"tools":[{"google_search":{}}]}"#);
    m.feed(first.as_bytes());
    assert_eq!(m.charge(MONTH, cut(1)).unwrap().web_searches, GROUNDING_QUERIES_ESTIMATE);
    // The same answer complete costs the queries it listed.
    let mut m = gemini_meter(r#"{"contents":[],"tools":[{"google_search":{}}]}"#);
    m.feed(first.as_bytes());
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, 1);
    // A request without a grounding tool gets no grounding estimate.
    let mut m = gemini_meter(r#"{"contents":[{"parts":[{"text":"googleSearch"}]}]}"#);
    m.feed(&first.as_bytes()[..40]);
    assert_eq!(m.charge(MONTH, cut(1)).unwrap().web_searches, 0);
    // Grounding metadata cut by a line break leaves the answer unsettled.
    let mut m = gemini_meter(r#"{"tools":[{"googleSearch":{}}]}"#);
    m.feed(b"data: {\"candidates\": [{\"groundingMetadata\": {\"webSearchQueries\": [\"a\"\n\n");
    m.feed(b"data: {\"usageMetadata\": {\"promptTokenCount\": 1000},\"modelVersion\": \"gemini-3.5-flash\"}\n\n");
    assert_eq!(m.charge(MONTH, DONE).unwrap().web_searches, GROUNDING_QUERIES_ESTIMATE);
}

#[test]
fn grounding_tools_are_found_however_the_body_spells_them() {
    for body in [
        r#"{"tools":[{"googleSearch":{}}]}"#,
        r#"{"tools":[{"google_search_retrieval":{"dynamicRetrievalConfig":{}}}]}"#,
        r#"{"tools":[{"googleMaps":{}}]}"#,
        r#"{"tools":[{"googleSearch":{}}]}"#,
        r#"{"tools":[{"googleSearch":{}}],"tools":[]}"#,
        r#"{"tools":[],"tools":[{"GOOGLE_SEARCH":{}}]}"#,
        "not json",
        r#"{"tools":[]} trailing"#,
    ] {
        assert!(may_ground(body.as_bytes()), "{body}");
    }
    let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
    assert!(may_ground(deep.as_bytes()), "too deep to read is read as grounding");
    for body in [
        r#"{"contents":[{"parts":[{"text":"googleSearch"}]}]}"#,
        r#"{"tools":[{"functionDeclarations":[{"name":"google_search","parameters":{}}]}]}"#,
        r#"{"tools":[{"urlContext":{}},{"codeExecution":{}}],"generationConfig":{"maxOutputTokens":10}}"#,
    ] {
        assert!(!may_ground(body.as_bytes()), "{body}");
    }
}

// ---- the worst case held while in flight (gap 9) ----------------------

#[test]
fn the_worst_case_holds_the_output_cap_input_as_cache_writes_and_grounding() {
    let body = r#"{"model":"claude-opus-5-5","max_tokens":10000,"messages":[]}"#;
    let m = anthropic_meter(body);
    let input = (body.len() as u64).div_ceil(3);
    // Opus 5.5: 1-hour writes $8, output $20 per million.
    let expect = (input as f64 * 8.0 + 10_000.0 * 20.0) / 1e6;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-12, "{}", m.worst_case(MONTH));
    // No `max_tokens`, no model: the largest output at the top rate.
    let m = anthropic_meter("{}");
    assert!((m.worst_case(MONTH) - (1.0 * 20.0 + 128_000.0 * 50.0) / 1e6).abs() < 1e-12);
    // Fast mode doubles it.
    let m = anthropic_meter(r#"{"model":"claude-opus-5-5","max_tokens":10000,"speed":"fast"}"#);
    assert!(m.worst_case(MONTH) > 2.0 * 10_000.0 * 20.0 / 1e6);
    // Gemini: the provider's output cap, and the grounding estimate when
    // the request may ground.
    let plain = r#"{"contents":[]}"#;
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: Some("gemini-3.5-flash".into()) });
    m.request(plain.as_bytes());
    let base = m.worst_case(MONTH);
    let input = (plain.len() as u64).div_ceil(3);
    assert!((base - (input as f64 * 1.50 + GEMINI_MAX_OUTPUT as f64 * 9.0) / 1e6).abs() < 1e-12, "{base}");
    let tools = r#"{"contents":[],"tools":[{"googleSearch":{}}]}"#;
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: Some("gemini-3.5-flash".into()) });
    m.request(tools.as_bytes());
    // A grounding tool's results join the input too (#2343): the window.
    let expect = (1_048_576.0 * 1.50 + GEMINI_MAX_OUTPUT as f64 * 9.0) / 1e6 + GROUNDING_QUERIES_ESTIMATE as f64 * 0.014;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-9, "{}", m.worst_case(MONTH));
    // The answer itself is charged what it reports, not the worst case.
    let mut m = anthropic_meter(body);
    m.answer(200, Some("text/event-stream"));
    m.feed(ANTHROPIC_SSE.as_bytes());
    assert_eq!(m.charge(MONTH, DONE), Some(anthropic_expected()));
}

// ---- input named by reference (#2343) ---------------------------------

#[test]
fn input_by_reference_is_found_however_the_body_spells_it() {
    let anthropic = |body: &str| names_input_by_reference(Provider::Anthropic, body.as_bytes());
    let gemini = |body: &str| names_input_by_reference(Provider::Gemini, body.as_bytes());
    for body in [
        r#"{"messages":[{"role":"user","content":[{"type":"document","source":{"type":"url","url":"https://example.com/a.pdf"}}]}]}"#,
        r#"{"messages":[{"role":"user","content":[{"type":"image","source":{"type":"file","file_id":"file_1"}}]}]}"#,
        r#"{"messages":[{"role":"user","content":[{"type":"image","source":{"file_id":"file_1"}}]}]}"#,
        r#"{"tools":[{"type":"web_fetch_20260209","name":"web_fetch"}]}"#,
        r#"{"tools":[{"type":"web_search_20250305","name":"web_search"}]}"#,
        // A repeated key and an escaped spelling are seen too.
        r#"{"source":{"type":"url","type":"base64"}}"#,
        r#"{"source":{"type":"url"}}"#,
        "not json",
    ] {
        assert!(anthropic(body), "{body}");
    }
    for body in [
        r#"{"model":"claude-opus-5-5","max_tokens":10,"messages":[{"role":"user","content":"type url file_id"}]}"#,
        r#"{"messages":[{"role":"user","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AA=="}}]}]}"#,
        r#"{"tools":[{"name":"fetch","input_schema":{"type":"object","properties":{"url":{"type":"string"}}}}]}"#,
        r#"{"contents":[{"parts":[{"fileData":{"fileUri":"x"}}]}]}"#,
    ] {
        assert!(!anthropic(body), "{body}");
    }
    for body in [
        r#"{"contents":[{"parts":[{"fileData":{"mimeType":"application/pdf","fileUri":"https://generativelanguage.googleapis.com/v1beta/files/a"}}]}]}"#,
        r#"{"contents":[{"parts":[{"file_data":{"file_uri":"gs://b/a.pdf"}}]}]}"#,
        r#"{"cachedContent":"cachedContents/abc","contents":[]}"#,
        r#"{"tools":[{"urlContext":{}}]}"#,
        r#"{"tools":[{"url_context":{}}]}"#,
        r#"{"tools":[{"googleSearch":{}}]}"#,
        r#"{"tools":[{"google_search_retrieval":{}}]}"#,
        r#"{"tools":[{"fileSearch":{"fileSearchStoreNames":["s"]}}]}"#,
        "not json",
    ] {
        assert!(gemini(body), "{body}");
    }
    for body in [
        r#"{"contents":[{"parts":[{"text":"fileData cachedContent urlContext"}]}]}"#,
        r#"{"contents":[{"parts":[{"inlineData":{"mimeType":"image/png","data":"AA=="}}]}],"tools":[{"codeExecution":{}}]}"#,
        r#"{"tools":[{"functionDeclarations":[{"name":"url_context","parameters":{}}]}]}"#,
    ] {
        assert!(!gemini(body), "{body}");
    }
}

#[test]
fn input_by_reference_holds_the_models_whole_window() {
    // Anthropic: the window as 1-hour cache writes, plus the output cap.
    let body = r#"{"model":"claude-opus-5-5","max_tokens":10000,"messages":[{"role":"user","content":[{"type":"document","source":{"type":"url","url":"https://example.com/a.pdf"}}]}]}"#;
    let m = anthropic_meter(body);
    let expect = (1_000_000.0 * 8.0 + 10_000.0 * 20.0) / 1e6;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-9, "{}", m.worst_case(MONTH));
    // A 200K model holds 200K.
    let body = r#"{"model":"claude-haiku-4-5","max_tokens":1000,"tools":[{"type":"web_fetch_20250910","name":"web_fetch"}],"messages":[]}"#;
    let m = anthropic_meter(body);
    let expect = (200_000.0 * 2.0 + 1_000.0 * 5.0) / 1e6;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-9, "{}", m.worst_case(MONTH));
    // The same request inline keeps today's reservation (body bytes / 3).
    let inline = r#"{"model":"claude-opus-5-5","max_tokens":10000,"messages":[{"role":"user","content":"read the pdf"}]}"#;
    let m = anthropic_meter(inline);
    let input = (inline.len() as u64).div_ceil(3);
    let expect = (input as f64 * 8.0 + 10_000.0 * 20.0) / 1e6;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-12);
    // Gemini: the window at the long-context rate past 200K (3.1 Pro).
    let cached = r#"{"cachedContent":"cachedContents/abc","contents":[]}"#;
    let mut m = Meter::new(Provider::Gemini, Billing::Usage { model: Some("gemini-3.1-pro-preview".into()) });
    m.request(cached.as_bytes());
    let expect = (1_048_576.0 * 4.0 + GEMINI_MAX_OUTPUT as f64 * 18.0) / 1e6;
    assert!((m.worst_case(MONTH) - expect).abs() < 1e-9, "{}", m.worst_case(MONTH));
    // The settled answer is still charged what it reports.
    let mut m = anthropic_meter(body);
    m.answer(200, Some("text/event-stream"));
    m.feed(ANTHROPIC_SSE.as_bytes());
    assert_eq!(m.charge(MONTH, DONE).map(|c| c.input), Some(anthropic_expected().input));
}
