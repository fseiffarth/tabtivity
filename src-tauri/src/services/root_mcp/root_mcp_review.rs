//! Root MCP's backend-owned copies and immutable, row-based write proposals.
//! Lock order: REVIEW_LOCK, then the calendar RMW lock. No AppHandle or IPC.
use crate::services::root_mcp::{self, Change, Effects, Stores};
use app_core::sync::LockExt;
use super::root_mcp_security::{self as security, Access};
use crate::services::calendar_store as calendar;
use crate::storage;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

static REVIEW_LOCK: Mutex<()> = Mutex::new(());
pub fn lock() -> MutexGuard<'static, ()> {
    REVIEW_LOCK.lock_ok()
}

// set_caldav_identity_at writes precisely these two fields. The fetch merge
// also replaces content; that content MUST participate in the precondition.
pub const SYNC_FIELDS: &[&str] = &["caldav_etag", "caldav_href"];
/// The store's own bookkeeping on a row (`rev`, #171): never part of what an
/// agent proposes, so it is ignored when a row is compared and carried from
/// the current row when one is written, exactly like the sync fields.
const STORE_FIELDS: &[&str] = &["rev"];
pub(crate) const CONFLICT: &str = "This entry changed since the agent looked at it";
/// An automatic write (`destructive` level) that could not be stored for a
/// reason other than a stale precondition: the store was unreadable, the disk
/// full. Nothing landed; the proposal is `failed`, never `conflicted`.
pub(crate) const FAILED: &str = "The change could not be stored (not a conflict); propose it again";
pub(crate) const PENDING_LIMIT: &str = "MCP pending proposal limit reached; review existing proposals";
pub(crate) const OUTSIDE_GRANT: &str = "Change touches rows outside this session's access grant";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Row {
    pub kind: String,
    pub op: String,
    pub pre: Option<Value>,
    pub post: Value,
    pub local: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Proposal {
    pub id: String,
    pub tab: String,
    pub tool: String,
    pub args: Value,
    pub created: String,
    pub rows: Vec<Row>,
    // Calendar routing and access are also bound to the review. Changing a
    // subscription while a proposal waits must not redirect an approved push.
    pub calendars: Vec<Value>,
    pub tainted: bool,
    // String, not an enum: future statuses survive an older reader's save.
    pub status: String,
    #[serde(default)]
    pub undo: bool,
    #[serde(default)]
    pub notified: bool,
    #[serde(default, flatten)]
    pub extra: serde_json::Map<String, Value>,
}

#[derive(Serialize)]
pub struct ReviewEntry {
    #[serde(flatten)]
    pub proposal: Proposal,
    pub digest: String,
    pub closed: bool,
}

pub fn digest(p: &Proposal) -> String {
    crate::digest::sha256_hex(
        serde_json::to_string(&json!([
            p.id,
            p.tab,
            p.tool,
            p.args,
            p.created,
            p.rows,
            p.calendars,
            p.undo,
            p.tainted,
            p.extra.get("mcp_access"), p.extra.get("mcp_caller"), p.extra.get("mcp_session")
        ]))
        .unwrap()
        .as_bytes(),
    )
}
fn log_path(state: &Path) -> PathBuf {
    state.join("root_mcp/proposals.json")
}
pub fn sandbox(state: &Path, tab: &str) -> PathBuf {
    // PTY ids are opaque, never path components supplied by an agent.
    state
        .join("root_mcp/sandboxes")
        .join(crate::digest::sha256_hex(tab.as_bytes()))
        .join("calendar.json")
}
pub fn load(state: &Path) -> Result<Vec<Proposal>, String> {
    let path = log_path(state);
    if !path.exists() {
        return Ok(Vec::new());
    }
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > security::MAX_LOG_BYTES as u64 {
        return Err("MCP proposal log exceeds its size limit".into());
    }
    storage::read_json(&path).map_err(|e| e.to_string())
}
fn save(state: &Path, proposals: &[Proposal]) -> Result<(), String> {
    // Unknown future statuses are never silently evicted either.
    let is_decided = |p: &Proposal| {
        matches!(
            p.status.as_str(),
            "applied" | "rejected" | "conflicted" | "undone" | "failed"
        )
    };
    let mut keep = proposals.to_vec();
    let mut decided = 0;
    keep.reverse();
    keep.retain(|p| {
        if is_decided(p) {
            decided += 1;
            decided <= 200
        } else {
            true
        }
    });
    keep.reverse();
    // History also goes by size, oldest first: every `off` and `destructive`
    // write is logged as `applied`, and big rows (a column reindex) can fill
    // the cap with fewer than 200. A save refused here would come after an
    // automatic write already landed — reported as failed, retried, doubled —
    // and every later one would land the same way. Sized as written (pretty,
    // which `load` measures): an entry's own pretty text, two more spaces of
    // indent per line inside the array, and its separator.
    let sizes: Vec<usize> = keep
        .iter()
        .map(|p| serde_json::to_vec_pretty(p).map(|v| v.len() + 2 * (v.iter().filter(|b| **b == b'\n').count() + 1) + 2))
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let mut total = sizes.iter().sum::<usize>() + 4;
    let mut evict = vec![false; keep.len()];
    for (i, p) in keep.iter().enumerate() {
        if total <= security::MAX_LOG_BYTES {
            break;
        }
        if is_decided(p) {
            evict[i] = true;
            total -= sizes[i];
        }
    }
    let mut evict = evict.into_iter();
    keep.retain(|_| !evict.next().unwrap_or(false));
    // What `write_json_atomic` puts on disk (pretty, a trailing newline) and
    // `load` measures — a compact count let a log through that `load` then
    // refused, which stopped every later call and the review panel.
    if serde_json::to_vec_pretty(&keep).map_err(|e| e.to_string())?.len() + 1 > security::MAX_LOG_BYTES {
        return Err("MCP proposal storage limit reached; review pending proposals".into());
    }
    storage::write_json_atomic(&log_path(state), &keep).map_err(|e| e.to_string())
}
/// Whether every row of an automatic write already holds in `data`: its
/// `post` is the current row (a delete: no row). What a proposal looks like
/// when the write landed but the log's `applied` save did not follow.
fn landed(data: &Value, p: &Proposal) -> bool {
    p.rows.iter().all(|r| {
        let current = row_at(data, &r.kind, &r.post["id"]);
        if r.op == "delete" { current.is_none() } else { same(&Some(r.post.clone()), &current) }
    })
}

/// The last replay `list` verified: the real file and the pending set it saw.
/// A panel that polls re-reads the log, not the calendar per proposal.
static LIST_SEEN: Mutex<Option<String>> = Mutex::new(None);

pub fn list(stores: &Stores) -> Result<Vec<ReviewEntry>, String> {
    let _guard = lock();
    let mut proposals = load(stores.state)?;
    let real_bytes = std::fs::read(stores.calendar).unwrap_or_default();
    let pending: Vec<(&str, &str)> = proposals.iter().filter(|p| p.status == "pending").map(|p| (p.id.as_str(), p.created.as_str())).collect();
    let signature = crate::digest::sha256_hex(serde_json::to_string(&json!([crate::digest::sha256_hex(&real_bytes), pending])).unwrap().as_bytes());
    let verified = LIST_SEEN.lock_ok().as_deref() == Some(signature.as_str());
    if !verified {
        let mut tabs = std::collections::HashSet::new();
        for p in &proposals {
            if p.status == "pending" {
                tabs.insert(p.tab.clone());
            }
        }
        let real = data_at(stores.calendar)?;
        let mut changed = false;
        for tab in tabs {
            // One working copy per tab, mutated in place: a proposal is checked
            // against a scratch clone only when the tab has more than one, and
            // then the clone is of the copy, not of the whole store again.
            let mut data = real.clone();
            for p in proposals
                .iter_mut()
                .filter(|p| p.tab == tab && p.status == "pending")
            {
                if p.undo && landed(&data, p) {
                    // An automatic write whose rows are already there: it was
                    // applied and the log did not get to say so.
                    p.status = "applied".into();
                    changed = true;
                    continue;
                }
                let mut candidate = data.clone();
                if apply_rows(&mut candidate, &p.rows, &p.calendars).is_ok() {
                    data = candidate;
                } else {
                    p.status = "conflicted".into();
                    changed = true;
                }
            }
        }
        if changed {
            save(stores.state, &proposals)?;
        }
        *LIST_SEEN.lock_ok() = Some(signature);
    }
    Ok(proposals
        .into_iter()
        .map(|p| ReviewEntry {
            digest: digest(&p),
            closed: !root_mcp::tab_active(&p.tab),
            proposal: p,
        })
        .collect())
}
pub fn pending_count(state: &Path) -> usize {
    load(state)
        .unwrap_or_default()
        .iter()
        .filter(|p| p.status == "pending")
        .count()
}
fn array_key(kind: &str) -> Result<&'static str, String> {
    match kind {
        "event" => Ok("events"),
        "task" => Ok("tasks"),
        "calendar" => Ok("calendars"),
        _ => Err("Unknown row kind".into()),
    }
}
fn board(data: &Value) -> Value {
    json!({"id": "board", "task_columns": data.get("task_columns").cloned().unwrap_or(json!([])),
        "board_upgrades": data.get("board_upgrades").cloned().unwrap_or(json!([]))})
}
fn row_at(data: &Value, kind: &str, id: &Value) -> Option<Value> {
    if kind == "board" {
        return Some(board(data));
    }
    data.get(array_key(kind).ok()?)?
        .as_array()?
        .iter()
        .find(|r| &r["id"] == id)
        .cloned()
}
fn comparable(mut row: Value) -> Value {
    if let Some(obj) = row.as_object_mut() {
        for key in SYNC_FIELDS.iter().chain(STORE_FIELDS) {
            obj.remove(*key);
        }
    }
    row
}
fn same(pre: &Option<Value>, current: &Option<Value>) -> bool {
    pre.clone().map(comparable) == current.clone().map(comparable)
}
fn put(data: &mut Value, r: &Row, post: Value) -> Result<(), String> {
    if r.kind == "board" {
        for key in ["task_columns", "board_upgrades"] {
            if post[key].as_array().is_some_and(Vec::is_empty) {
                data.as_object_mut().unwrap().remove(key);
            } else {
                data[key] = post[key].clone();
            }
        }
        return Ok(());
    }
    let key = array_key(&r.kind)?;
    let rows = data[key].as_array_mut().ok_or("Invalid calendar store")?;
    let slot = rows.iter().position(|v| v["id"] == post["id"]);
    match (r.op.as_str(), slot) {
        ("delete", Some(i)) => {
            rows.remove(i);
        }
        ("upsert", Some(i)) => rows[i] = post,
        ("upsert", None) => rows.push(post),
        _ => return Err(CONFLICT.into()),
    }
    Ok(())
}
fn change(r: &Row, row: Value) -> Option<Change> {
    let kind = match r.kind.as_str() {
        "event" => "event",
        "task" => "task",
        "calendar" => "calendar",
        _ => return None,
    };
    Some(Change {
        kind,
        op: if r.op == "delete" { "delete" } else { "upsert" },
        row,
        local: r.local,
    })
}

/// Work on a private Value; the caller writes only when ALL rows pass.
pub fn apply_rows(
    data: &mut Value,
    rows: &[Row],
    calendars: &[Value],
) -> Result<Vec<Change>, String> {
    for expected in calendars {
        let actual = row_at(data, "calendar", &expected["id"]);
        if actual.map(comparable) != Some(comparable(expected.clone())) || expected["readonly"] == true {
            return Err(CONFLICT.into());
        }
    }
    let mut effects = Vec::new();
    for r in rows {
        let current = row_at(data, &r.kind, &r.post["id"]);
        if !same(&r.pre, &current) {
            return Err(CONFLICT.into());
        }
        if r.kind == "calendar" && r.op == "delete" {
            // Undo a calendar create only while it is still empty.
            for key in ["events", "tasks"] {
                if data[key]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v["calendar_id"] == r.post["id"]))
                {
                    return Err(CONFLICT.into());
                }
            }
        }
        let mut post = r.post.clone();
        if let Some(current) = current {
            // Deletions address today's resource. Ordinary edits keep fresh
            // push metadata; a relocation deliberately drops the old address.
            // The store's own revision rides along whatever the edit is: the
            // write path stamps the next one from it.
            let carried: Vec<&str> = if r.op == "delete" || current["calendar_id"] == post["calendar_id"] {
                SYNC_FIELDS.iter().chain(STORE_FIELDS).copied().collect()
            } else {
                STORE_FIELDS.to_vec()
            };
            for key in carried {
                if let Some(v) = current.get(key) {
                    post[key] = v.clone();
                } else if let Some(obj) = post.as_object_mut() {
                    obj.remove(key);
                }
            }
        }
        put(data, r, post.clone())?;
        if let Some(c) = change(r, post) {
            effects.push(c);
        }
    }
    Ok(effects)
}

fn data_at(path: &Path) -> Result<Value, String> {
    serde_json::to_value(calendar::read_data(path)?).map_err(|e| e.to_string())
}
fn rebuild(stores: &Stores, tab: &str, proposals: &mut [Proposal]) -> Result<PathBuf, String> {
    let path = sandbox(stores.state, tab);
    let real_bytes = match std::fs::read(stores.calendar) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(e.to_string()),
    };
    let pending: Vec<&Proposal> = proposals
        .iter()
        .filter(|p| p.tab == tab && p.status == "pending")
        .collect();
    let signature = crate::digest::sha256_hex(
        serde_json::to_string(&json!([crate::digest::sha256_hex(&real_bytes), pending, stores.access]))
            .unwrap()
            .as_bytes(),
    );
    let stamp_path = path.with_extension("stamp.json");
    if let (Ok(stamp), Ok(copy)) = (
        storage::read_json::<Value>(&stamp_path),
        std::fs::read(&path),
    ) {
        if stamp["source"] == signature && stamp["copy"] == crate::digest::sha256_hex(&copy) {
            return Ok(path);
        }
    }
    let mut data = data_at(stores.calendar)?;
    for p in proposals
        .iter_mut()
        .filter(|p| p.tab == tab && p.status == "pending")
    {
        let mut candidate = data.clone();
        if apply_rows(&mut candidate, &p.rows, &p.calendars).is_ok() {
            data = candidate;
        } else {
            p.status = "conflicted".into();
        }
    }
    stores.access.filter_calendar(&mut data);
    storage::write_json_atomic(&path, &data).map_err(|e| e.to_string())?;
    let copy = std::fs::read(&path).map_err(|e| e.to_string())?;
    storage::write_json_atomic(
        &stamp_path,
        &json!({"source": signature, "copy": crate::digest::sha256_hex(&copy)}),
    )
    .map_err(|e| e.to_string())?;
    Ok(path)
}

fn capture(before: &Value, after: &Value, changes: &[Change]) -> Result<Vec<Row>, String> {
    let mut cursor = before.clone();
    let mut rows = Vec::new();
    // Preserve relocation's delete/upsert ordering for the CalDAV event path.
    for c in changes {
        let r = Row {
            kind: c.kind.into(),
            op: c.op.into(),
            pre: row_at(&cursor, c.kind, &c.row["id"]),
            post: c.row.clone(),
            local: c.local,
        };
        put(&mut cursor, &r, r.post.clone())?;
        rows.push(r);
    }
    // A first board move seeds columns and normalizes other cards. Capture
    // these side effects too; a Change alone does not describe the whole write.
    for kind in ["calendar", "event", "task"] {
        let key = array_key(kind)?;
        for post in after[key].as_array().ok_or("Invalid calendar store")? {
            let pre = row_at(&cursor, kind, &post["id"]);
            if !same(&pre, &Some(post.clone())) {
                // A card the seeding merely filed into a column is not part of
                // the write: the store derives that placement on every read
                // once the board exists, so the proposal carries only the
                // board row. It is also what keeps a first move on a big
                // unplaced board inside the batch limit.
                if kind == "task" && pre.as_ref().is_some_and(|pre| placement_backfill(pre, post)) {
                    continue;
                }
                rows.push(Row {
                    kind: kind.into(),
                    op: "upsert".into(),
                    pre,
                    post: post.clone(),
                    local: true,
                });
            }
        }
    }
    if board(before) != board(after) {
        rows.push(Row {
            kind: "board".into(),
            op: "upsert".into(),
            pre: Some(board(before)),
            post: board(after),
            local: true,
        });
    }
    Ok(rows)
}
/// `post` is `pre` with a column and rank filled in where there was none.
fn placement_backfill(pre: &Value, post: &Value) -> bool {
    let unplaced = pre["column"].as_str().is_none_or(str::is_empty);
    let (pre, post) = (comparable(pre.clone()), comparable(post.clone()));
    let (Some(a), Some(b)) = (pre.as_object(), post.as_object()) else { return false };
    unplaced && a.iter().all(|(k, v)| k == "column" || k == "rank" || b.get(k) == Some(v))
        && b.iter().all(|(k, v)| k == "column" || k == "rank" || a.get(k) == Some(v))
}

fn calendar_context(before: &Value, after: &Value, rows: &[Row]) -> Result<Vec<Value>, String> {
    let mut calendars = Vec::new();
    for r in rows
        .iter()
        .filter(|r| matches!(r.kind.as_str(), "event" | "task"))
    {
        for row in r.pre.iter().chain(std::iter::once(&r.post)) {
            let id = &row["calendar_id"];
            let cal = row_at(before, "calendar", id)
                .or_else(|| row_at(after, "calendar", id))
                .ok_or("Calendar no longer exists")?;
            if cal["readonly"] == true {
                return Err("Calendar is read-only".into());
            }
            if !calendars.contains(&cal) {
                calendars.push(cal);
            }
        }
    }
    Ok(calendars)
}
/// The calendars a CalDAV account syncs (`<state>/caldav/accounts.json`,
/// `CalDavCalendarRef::calendar_id`). No file is no account; one that cannot
/// be read or parsed is an `Err`, which [`touches_caldav`] counts as touching.
fn caldav_calendar_ids(state: &Path) -> Result<std::collections::HashSet<String>, String> {
    let path = crate::services::caldav::accounts_path_in(state);
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Default::default()),
        Err(e) => return Err(e.to_string()),
    };
    let accounts: crate::schema::caldav::CalDavAccounts =
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(accounts.accounts.into_iter().flat_map(|a| a.calendars).map(|c| c.calendar_id).collect())
}

/// Whether a write reaches a CalDAV server once applied: a captured row (as
/// it was or as it will be) has a server copy (`caldav_href`), or sits in a
/// calendar a CalDAV account syncs. Such a write always stages, whatever the
/// review level: an applied row is pushed by the window at once
/// (`RootOverlay`'s change listener → `notifyCalendarWrite`), and a server
/// change is seen by everyone sharing that calendar. Fails closed.
fn touches_caldav(state: &Path, rows: &[Row]) -> bool {
    let mut calendars = Vec::new();
    for row in rows.iter().flat_map(|r| r.pre.iter().chain(std::iter::once(&r.post))) {
        let href = row.get(calendar::CALDAV_HREF_KEY).and_then(Value::as_str);
        if href.is_some_and(|h| !h.trim().is_empty()) {
            return true;
        }
        // A calendar row is addressed by its own id; an event or card by its
        // `calendar_id`. The board row has neither.
        let key = if row.get("calendar_id").is_some() { "calendar_id" } else { "id" };
        if let Some(id) = row.get(key).and_then(Value::as_str) {
            calendars.push(id.to_string());
        }
    }
    if calendars.is_empty() {
        return false;
    }
    match caldav_calendar_ids(state) {
        Ok(synced) => calendars.iter().any(|id| synced.contains(id)),
        Err(_) => true,
    }
}

pub fn level(settings: &Path) -> String {
    storage::read_json::<crate::schema::Settings>(settings)
        .ok()
        .and_then(|s| s.root_mcp_review)
        .filter(|s| matches!(s.as_str(), "all" | "destructive" | "off"))
        .unwrap_or_else(|| "all".into())
}

pub fn call(
    stores: &Stores,
    tab: &str,
    name: &str,
    args: &Value,
) -> Result<(Value, Effects), String> {
    stores.check()?;
    if !stores.access.allows(stores.caller, name) { return Err("unknown tool".into()); }
    // Before the lock: the sweeps touch no calendar row, and a git sweep can run
    // for its whole deadline — held across it, the lock would stall every
    // review decision and every tab teardown for that long.
    if security::tool(name).is_some_and(|t| t.family == "projects") {
        return root_mcp::call_tool(stores, name, args);
    }
    let _guard = lock();
    stores.check()?;
    // A reader's taint is its class; a local-model tab's is latched by its
    // first mail read. Either way every write stages, additive ones included,
    // and `off` cannot lower that.
    let reader = stores.caller == root_mcp::Caller::Reader
        || stores.session.is_some_and(|s| s.tainted(stores.state));
    let scoped = !stores.access.calendars.all || !stores.access.projects.all;
    let level = if reader || scoped { "all".to_string() } else { stores.policy.review.clone() };
    let write = security::tool(name).is_some_and(|t| t.write);
    // `off` serves reads straight from the store. A write still takes the
    // capture path: one that reaches a CalDAV server stages like any other
    // level's, and the rest land at once (`automatic` below).
    if level == "off" && !write && name != "proposals_list" {
        return root_mcp::call_tool(stores, name, args);
    }
    let mut proposals = load(stores.state)?;
    if write {
        let pending = proposals.iter().filter(|p| p.status == "pending").count();
        let own = proposals.iter().filter(|p| p.status == "pending" && p.tab == tab).count();
        if pending >= security::MAX_PENDING || own >= security::MAX_PENDING_PER_TAB {
            return Err(PENDING_LIMIT.into());
        }
    }
    // Rebuild on a changed real file or proposal sequence. Its one edit to the
    // log is a status; an untouched log is not rewritten on every read.
    let statuses = |ps: &[Proposal]| ps.iter().map(|p| p.status.clone()).collect::<Vec<_>>();
    let loaded = statuses(&proposals);
    let path = if level != "off" || write {
        Some(rebuild(stores, tab, &mut proposals)?)
    } else {
        None
    };
    let dropped: Vec<String> = proposals
        .iter()
        .filter(|p| p.tab == tab && p.status == "conflicted" && !p.notified)
        .map(|p| p.id.clone())
        .collect();
    if statuses(&proposals) != loaded {
        save(stores.state, &proposals)?;
    }
    if name == "proposals_list" {
        let own: Vec<Value> = proposals
            .iter()
            .filter(|p| p.tab == tab)
            .map(|p| json!({"id": p.id, "tool": p.tool, "status": p.status}))
            .collect();
        if !dropped.is_empty() {
            for p in &mut proposals {
                if dropped.contains(&p.id) {
                    p.notified = true;
                }
            }
            save(stores.state, &proposals)?;
        }
        return Ok((
            json!({"proposals": own, "dropped_proposals": dropped}),
            Effects::default(),
        ));
    }
    let view = Stores {
        calendar: path.as_deref().unwrap_or(stores.calendar),
        projects: stores.projects,
        settings: stores.settings,
        state: stores.state,
        caller: stores.caller,
        mail: stores.mail,
        reader_refusal: stores.reader_refusal,
        policy: stores.policy.clone(), access: stores.access.clone(), session: stores.session, deadline: stores.deadline,
    };
    let before = data_at(view.calendar)?;
    stores.check()?;
    let (mut value, mut effects) = root_mcp::call_tool(&view, name, args)?;
    if path.is_some() {
        let after = data_at(view.calendar)?;
        let rows = capture(&before, &after, &effects.changes)?;
        if !rows.is_empty() {
            if rows.len() > security::MAX_ROWS {
                return Err(format!("Change touches {} rows, more than the {} one proposal may hold; split it", rows.len(), security::MAX_ROWS));
            }
            if rows.iter().any(|r|
                !stores.access.row(&r.kind, &r.post) || r.pre.as_ref().is_some_and(|pre| !stores.access.row(&r.kind, pre))) {
                return Err(OUTSIDE_GRANT.into());
            }
            stores.check()?;
            let calendars = calendar_context(&before, &after, &rows)?;
            // A CalDAV write never lands unseen (decision E3): checked last,
            // since it reads the accounts file.
            let automatic = match level.as_str() {
                "destructive" => security::tool(name).is_some_and(|t| t.write && !t.destructive),
                "off" => write,
                _ => false,
            } && !touches_caldav(stores.state, &rows);
            let mut p = Proposal {
                id: root_mcp::mint_token().ok_or("No OS entropy")?,
                tab: tab.into(),
                tool: name.into(),
                args: args.clone(),
                created: crate::clock::now_ms().to_string(),
                rows,
                calendars,
                tainted: reader,
                status: "pending".into(),
                undo: automatic,
                notified: false,
                extra: serde_json::from_value(json!({
                    "mcp_access": stores.access, "mcp_caller": stores.caller,
                    "mcp_session": stores.session.map(|s| &s.id),
                })).unwrap(),
            };
            effects.changes.clear();
            if automatic {
                // Applied first, logged once: a log that says `pending` for a
                // change that landed is the one state `list` cannot tell from
                // a real pending row without this ordering (and it re-checks
                // an `undo` row against the store for the crash in between).
                match calendar::apply_change_at(stores.calendar, &p.rows, &p.calendars) {
                    Ok(changes) => {
                        effects.changes = changes;
                        p.status = "applied".into();
                    }
                    Err(e) if e == CONFLICT => p.status = "conflicted".into(),
                    Err(e) => {
                        p.status = "failed".into();
                        p.extra.insert("error".into(), json!(e));
                    }
                }
            }
            proposals.push(p.clone());
            save(stores.state, &proposals)?;
            if p.status == "conflicted" {
                return Err(CONFLICT.into());
            }
            if p.status == "failed" {
                return Err(FAILED.into());
            }
            if !value.is_object() {
                value = json!({"result": value});
            }
            value["staged"] = json!(p.status == "pending");
            value["proposal"] = json!(p.id);
            value["proposal_status"] = json!(p.status);
        }
    }
    if !dropped.is_empty() {
        if !value.is_object() {
            value = json!({"result": value});
        }
        value["dropped_proposals"] = json!(dropped);
        for p in &mut proposals {
            if dropped.contains(&p.id) {
                p.notified = true;
            }
        }
        save(stores.state, &proposals)?;
    }
    Ok((value, effects))
}

fn check_proposal_access(p: &Proposal) -> Result<(), String> {
    let Some(value) = p.extra.get("mcp_access") else { return Ok(()) }; // pre-policy proposals
    let original = Access::from_stored(value).map_err(|_| "Invalid proposal grant")?;
    let caller: root_mcp::Caller = serde_json::from_value(p.extra.get("mcp_caller").cloned().unwrap_or(Value::Null))
        .map_err(|_| "Invalid proposal caller")?;
    let current = root_mcp::sessions().into_iter().find(|s| Some(s.id.as_str()) == p.extra.get("mcp_session").and_then(Value::as_str));
    for access in std::iter::once(&original).chain(current.as_ref().map(|s| &s.access)) {
        if !access.allows(caller, &p.tool) || p.rows.iter().any(|r|
            !access.row(&r.kind, &r.post) || r.pre.as_ref().is_some_and(|pre| !access.row(&r.kind, pre))) {
            return Err("Proposal is outside its session's access grant".into());
        }
    }
    Ok(())
}

pub fn decide(stores: &Stores, id: &str, seen: &str, action: &str) -> Result<Vec<Change>, String> {
    let _guard = lock();
    decide_locked(stores, id, seen, action)
}
fn decide_locked(
    stores: &Stores,
    id: &str,
    seen: &str,
    action: &str,
) -> Result<Vec<Change>, String> {
    let mut proposals = load(stores.state)?;
    let index = proposals
        .iter()
        .position(|p| p.id == id)
        .ok_or("Proposal no longer exists")?;
    let p = &mut proposals[index];
    if digest(p) != seen {
        return Err("Proposal changed; refresh the review".into());
    }
    let mut effects = Vec::new();
    match action {
        "reject" if matches!(p.status.as_str(), "pending" | "conflicted") => {
            p.status = "rejected".into()
        }
        "apply" if p.status == "pending" => {
            check_proposal_access(p)?;
            match calendar::apply_change_at(stores.calendar, &p.rows, &p.calendars) {
                Ok(changes) => {
                    effects = changes;
                    p.status = "applied".into();
                }
                Err(_) => p.status = "conflicted".into(),
            }
        }
        "undo" if p.status == "applied" && p.undo => {
            let rows: Vec<Row> = p
                .rows
                .iter()
                .rev()
                .map(|r| Row {
                    kind: r.kind.clone(),
                    op: if r.pre.is_none() { "delete" } else { "upsert" }.into(),
                    pre: if r.op == "delete" {
                        None
                    } else {
                        Some(r.post.clone())
                    },
                    post: r.pre.clone().unwrap_or_else(|| r.post.clone()),
                    local: r.local,
                })
                .collect();
            match calendar::apply_change_at(stores.calendar, &rows, &p.calendars) {
                Ok(changes) => {
                    effects = changes;
                    p.status = "undone".into();
                }
                Err(_) => p.status = "conflicted".into(),
            }
        }
        _ => return Err("Proposal cannot be decided in this state".into()),
    }
    let tab = p.tab.clone();
    save(stores.state, &proposals)?;
    // Closing a tab removes its sandbox; a later decision must not recreate it.
    if root_mcp::tab_active(&tab) {
        // Next tool call rebuilds using its own scope. Never write an
        // unrestricted review view into an agent's scoped sandbox.
        if let Some(dir) = sandbox(stores.state, &tab).parent() { let _ = std::fs::remove_dir_all(dir); }
    } else {
        // Replay in memory to invalidate dependent rows without a directory.
        let mut data = data_at(stores.calendar)?;
        for p in proposals
            .iter_mut()
            .filter(|p| p.tab == tab && p.status == "pending")
        {
            let mut next = data.clone();
            if apply_rows(&mut next, &p.rows, &p.calendars).is_ok() {
                data = next;
            } else {
                p.status = "conflicted".into();
            }
        }
    }
    save(stores.state, &proposals)?;
    Ok(effects)
}

#[derive(Deserialize)]
pub struct Approval {
    pub id: String,
    pub digest: String,
}
pub fn apply_all(stores: &Stores, approvals: &[Approval]) -> Result<Vec<Change>, String> {
    let _guard = lock();
    let proposals = load(stores.state)?;
    // Validate the entire displayed set before applying anything. Never pick
    // up proposals created after the user rendered the review.
    for a in approvals {
        let p = proposals
            .iter()
            .find(|p| p.id == a.id)
            .ok_or("Proposal no longer exists")?;
        check_proposal_access(p)?;
        if p.status != "pending" || digest(p) != a.digest {
            return Err("Proposal changed; refresh the review".into());
        }
    }
    let mut changes = Vec::new();
    for p in proposals
        .iter()
        .filter(|p| approvals.iter().any(|a| a.id == p.id))
    {
        // Earlier approval may have conflicted a dependent proposal.
        if load(stores.state)?
            .iter()
            .any(|v| v.id == p.id && v.status == "pending")
        {
            changes.extend(decide_locked(stores, &p.id, &digest(p), "apply")?);
        }
    }
    Ok(changes)
}

/// Remove every per-tab copy whose tab holds no token: at startup (nothing is
/// live yet, so every copy a crash left goes) and on a clean quit. Copies are
/// rebuilt from the log on the next call, so nothing is lost with them.
pub fn sweep_sandboxes(state: &Path) {
    let _guard = lock();
    let Ok(entries) = std::fs::read_dir(state.join("root_mcp/sandboxes")) else { return };
    let live: std::collections::HashSet<String> =
        root_mcp::sessions().into_iter().map(|s| crate::digest::sha256_hex(s.tab.as_bytes())).collect();
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(|name| live.contains(name)) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

pub fn cleanup_tab(state: &Path, tab: &str) {
    let _guard = lock();
    // A replacement spawn can already own this tab; never remove its view.
    if !root_mcp::tab_active(tab) {
        if let Some(dir) = sandbox(state, tab).parent() { let _ = std::fs::remove_dir_all(dir); }
    }
}
pub fn on_tab_gone(state: &Path, tab: &str) {
    // Every tab teardown lands here, MCP or not, and some callers are async
    // commands: a tab that held no token and left no view has no lock to wait for.
    // Memory only: the tmux session may outlive its PTY, and the reattach
    // record keeps its row for a later reattach (`root_mcp_reattach`).
    let held = root_mcp::release_tab(tab);
    root_mcp::forget_stale(tab);
    if held || sandbox(state, tab).parent().is_some_and(Path::exists) {
        cleanup_tab(state, tab);
    }
}

/// Invalidate the generation before waiting for queued review operations.
pub fn on_spawn_gone(state: &Path, token: &str) {
    if let Some(identity) = root_mcp::revoke_token(token) { cleanup_tab(state, &identity.tab); }
}

#[cfg(test)]
mod tests;
