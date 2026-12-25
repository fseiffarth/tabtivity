//! The message list a Gemini JSONL session replays into, indexed by id. The
//! file is the agent's to write and up to 64 MiB, so no record may cost a
//! pass over the list (threat model gap 187).

use std::collections::{BTreeSet, HashMap};

use serde_json::Value;

struct Slot {
    message: Value,
    /// Where each of the message's `toolCalls` ids first is, once one was
    /// patched.
    calls: Option<HashMap<String, usize>>,
}

#[derive(Default)]
pub(super) struct Messages {
    /// In order; a removed or moved message leaves a gap.
    slots: Vec<Option<Slot>>,
    live: usize,
    /// The places of each id ([`key_of`]).
    places: HashMap<String, BTreeSet<usize>>,
}

/// An id as a map key. Never empty, which is what a message without one has.
fn key(id: &Value) -> String {
    id.to_string()
}

fn key_of(message: &Value) -> String {
    message.get("id").map(key).unwrap_or_default()
}

impl Messages {
    fn push(&mut self, slot: Slot) {
        self.places.entry(key_of(&slot.message)).or_default().insert(self.slots.len());
        self.slots.push(Some(slot));
        self.live += 1;
    }

    /// The first message with this id.
    fn first(&self, id: &Value) -> Option<usize> {
        self.places.get(&key(id))?.first().copied()
    }

    fn take(&mut self, at: usize) -> Option<Slot> {
        let slot = self.slots.get_mut(at)?.take()?;
        let key = key_of(&slot.message);
        if let Some(places) = self.places.get_mut(&key) {
            places.remove(&at);
            if places.is_empty() {
                self.places.remove(&key);
            }
        }
        self.live -= 1;
        Some(slot)
    }

    /// Close the gaps once they outnumber the messages.
    fn compact(&mut self) {
        if self.slots.len() <= 2 * self.live + 1024 {
            return;
        }
        let slots = std::mem::take(&mut self.slots);
        self.places.clear();
        self.live = 0;
        for slot in slots.into_iter().flatten() {
            self.push(slot);
        }
    }

    /// `$set`: the whole list anew.
    pub(super) fn replace_all(&mut self, messages: &[Value]) {
        *self = Self::default();
        for message in messages {
            self.push(Slot { message: message.clone(), calls: None });
        }
    }

    /// A message record: over the first with its id, else at the end.
    pub(super) fn record(&mut self, message: Value) {
        let at = message.get("id").and_then(|id| self.first(id));
        let slot = Slot { message, calls: None };
        match at {
            Some(at) => self.slots[at] = Some(slot),
            None => self.push(slot),
        }
    }

    /// `$rewindTo`: drop that message and all after it; all, when it is unknown.
    pub(super) fn rewind(&mut self, id: &str) {
        let at = self.first(&Value::from(id)).unwrap_or(0);
        while self.slots.len() > at {
            self.take(self.slots.len() - 1);
            self.slots.pop();
        }
    }

    pub(super) fn set_content(&mut self, id: &str, content: &Value) {
        let Some(at) = self.first(&Value::from(id)) else { return };
        if let Some(slot) = self.slots[at].as_mut() {
            slot.message["content"] = content.clone();
        }
    }

    /// A patch of calls' results, by the message's and each call's id.
    pub(super) fn set_results(&mut self, id: &str, patches: &[Value]) {
        let Some(at) = self.first(&Value::from(id)) else { return };
        let Some(Slot { message, calls }) = self.slots[at].as_mut() else { return };
        let calls = calls.get_or_insert_with(|| {
            let mut places = HashMap::new();
            for (at, call) in message.get("toolCalls").and_then(Value::as_array).into_iter().flatten().enumerate() {
                if let Some(id) = call.get("id") {
                    places.entry(key(id)).or_insert(at);
                }
            }
            places
        });
        for patch in patches {
            let (Some(call), Some(result)) = (patch.get("id"), patch.get("result")) else { continue };
            if let Some(&at) = calls.get(&key(call)) {
                message["toolCalls"][at]["result"] = result.clone();
            }
        }
    }

    /// `removeIds`: every message with one of these ids; `null` also takes the
    /// ones with none.
    pub(super) fn remove(&mut self, ids: &[Value]) {
        for id in ids {
            let without = if id.is_null() { self.places.remove("") } else { None };
            for at in self.places.remove(&key(id)).into_iter().chain(without).flatten() {
                self.slots[at] = None;
                self.live -= 1;
            }
        }
        self.compact();
    }

    /// `orderIds`: move these to the end, in this order.
    pub(super) fn order(&mut self, ids: &[Value]) {
        let moved: Vec<Slot> = ids.iter().filter_map(|id| self.first(id).and_then(|at| self.take(at))).collect();
        for slot in moved {
            self.push(slot);
        }
        self.compact();
    }

    pub(super) fn into_vec(self) -> Vec<Value> {
        self.slots.into_iter().flatten().map(|slot| slot.message).collect()
    }
}
