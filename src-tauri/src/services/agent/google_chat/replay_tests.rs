//! The Gemini JSONL replay (gap 187): the same record as the plain search it
//! replaced, in a time that does not grow with the square of the file.

use std::time::Duration;

use serde_json::{json, Value};

use super::gemini_record;

/// `raw` replayed, failing the test rather than hanging it.
fn within(raw: String) -> Value {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(gemini_record(&raw, true).unwrap());
    });
    rx.recv_timeout(Duration::from_secs(10)).expect("too slow")
}

fn jsonl(lines: impl IntoIterator<Item = Value>) -> String {
    lines.into_iter().map(|line| format!("{line}\n")).collect()
}

/// The replay as it was: every lookup a search of the whole list.
fn reference(lines: &[Value]) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    let id_is = |message: &Value, id: &str| message.get("id").and_then(Value::as_str) == Some(id);
    for value in lines {
        if let Some(rewind) = value.get("$rewindTo").and_then(Value::as_str) {
            messages.truncate(messages.iter().position(|m| id_is(m, rewind)).unwrap_or(0));
        } else if let Some(patch) = value.get("$patch") {
            for update in std::iter::once(patch).chain(patch.get("updates").and_then(Value::as_array).into_iter().flatten()) {
                let Some(id) = update.get("id").and_then(Value::as_str) else { continue };
                if let Some(content) = update.get("content") {
                    if let Some(m) = messages.iter_mut().find(|m| id_is(m, id)) {
                        m["content"] = content.clone();
                    }
                }
                let Some(calls) = update.get("toolCalls").and_then(Value::as_array) else { continue };
                let Some(m) = messages.iter_mut().find(|m| id_is(m, id)) else { continue };
                for patch in calls {
                    let (Some(call), Some(result)) = (patch.get("id"), patch.get("result")) else { continue };
                    let known = m.get_mut("toolCalls").and_then(Value::as_array_mut).and_then(|r| r.iter_mut().find(|k| k.get("id") == Some(call)));
                    if let Some(known) = known {
                        known["result"] = result.clone();
                    }
                }
            }
            if let Some(ids) = patch.get("removeIds").and_then(Value::as_array) {
                messages.retain(|m| !ids.contains(&m["id"]));
            }
            if let Some(ids) = patch.get("orderIds").and_then(Value::as_array) {
                let mut ordered = Vec::new();
                for id in ids {
                    if let Some(at) = messages.iter().position(|m| m.get("id") == Some(id)) {
                        ordered.push(messages.remove(at));
                    }
                }
                messages.extend(ordered);
            }
        } else if let Some(set) = value.get("$set") {
            if let Some(all) = set.get("messages") {
                messages = all.as_array().unwrap().clone();
            }
        } else if value.get("id").and_then(Value::as_str).is_some() {
            if let Some(old) = messages.iter_mut().find(|m| m.get("id") == value.get("id")) {
                *old = value.clone();
            } else {
                messages.push(value.clone());
            }
        }
    }
    messages
}

#[test]
fn the_replay_matches_the_plain_search_it_replaced() {
    let mut state = 0x2545_f491_4f6c_dd1d_u64;
    let mut pick = move |n: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % n
    };
    for _ in 0..300 {
        let mut lines = Vec::new();
        for step in 0..60 {
            let id = |n: u64| format!("m{n}");
            let some = |n: u64| if n == 0 { Value::Null } else if n == 1 { json!(7) } else { json!(format!("m{n}")) };
            let calls = |a: u64, b: u64| json!([{"id": format!("c{a}"), "n": step}, {"id": format!("c{b}")}, {"n": 1}]);
            lines.push(match pick(9) {
                0 | 1 => json!({"id": id(pick(8)), "content": step, "toolCalls": calls(pick(3), pick(3))}),
                2 => json!({"$rewindTo": id(pick(10))}),
                3 => json!({"$patch": {"id": id(pick(8)), "content": step, "updates": [{"id": id(pick(8)), "toolCalls": [{"id": format!("c{}", pick(4)), "result": step}]}]}}),
                4 => json!({"$patch": {"removeIds": [some(pick(10)), some(pick(10))]}}),
                5 => json!({"$patch": {"orderIds": [some(pick(8)), some(pick(8)), some(pick(8)), some(pick(8))]}}),
                // A whole list, with duplicate and missing ids.
                6 => json!({"$set": {"messages": [{"id": id(pick(3)), "a": step}, {"content": 1}, {"id": null}, {"id": 7}, {"id": id(pick(3)), "toolCalls": calls(1, 1)}, "text"]}}),
                7 => json!({"$patch": {"id": id(pick(8)), "content": step}}),
                _ => json!({"id": id(pick(8)), "b": step}),
            });
        }
        let read = gemini_record(&jsonl(lines.clone()), true).unwrap();
        assert_eq!(read["messages"], Value::Array(reference(&lines)), "{lines:#?}");
    }
}

#[test]
fn records_and_patches_by_id_do_not_search_the_whole_list() {
    let n = 30_000;
    let messages = || (0..n).map(|i| json!({"id": format!("m{i}")}));
    let last = format!("m{}", n - 1);
    let patches = (0..n).map(|i| json!({"$patch": {"id": last, "content": i}}));
    assert_eq!(within(jsonl(messages().chain(patches)))["messages"].as_array().unwrap().len(), n);
    // Each a whole pass over the list before.
    let small = (0..n).map(|_| json!({"$patch": {"removeIds": [], "orderIds": ["m0"]}}));
    assert_eq!(within(jsonl(messages().chain(small)))["messages"].as_array().unwrap().len(), n);
    let ids: Vec<String> = (0..n).map(|i| format!("m{i}")).rev().collect();
    let all = [json!({"$patch": {"orderIds": ids}}), json!({"$patch": {"removeIds": ids}})];
    assert_eq!(within(jsonl(messages().chain(all)))["messages"], json!([]));
}

#[test]
fn patched_calls_do_not_search_the_whole_message() {
    let n = 15_000;
    let calls: Vec<Value> = (0..n).map(|i| json!({"id": format!("c{i}")})).collect();
    let patches = (0..n).map(|_| json!({"$patch": {"id": "a", "toolCalls": [{"id": format!("c{}", n - 1), "result": 1}]}}));
    let read = within(jsonl([json!({"id": "a", "toolCalls": calls})].into_iter().chain(patches)));
    assert_eq!(read["messages"][0]["toolCalls"][n - 1]["result"], 1);
}
