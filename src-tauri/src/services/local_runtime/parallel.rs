//! How many requests one loaded model of a runtime answers at once
//! (`LocalRuntimeSetting::parallel`, default 1): llama.cpp's `-np`, LM
//! Studio's load `parallel`. The other kinds have no such setting here.
//!
//! * **Every request keeps the window a single one gets.** Both engines take
//!   the context for all slots together: llama-server divides `-c` by `-np`
//!   (b12952, `n_ctx_seq = n_ctx / n_seq_max`), LM Studio shares one cache. So
//!   the context grows with the slots, never the reverse: an agent's prompt
//!   does not fit in a quarter of 32768.
//! * **What an agent is told is its share.** llama-server reports the window
//!   of one slot itself (`meta.n_ctx`); LM Studio reports the whole context
//!   ([`share`]).
//! * The number is read when a llama.cpp server is started or an LM Studio
//!   model is loaded from here; what already runs keeps what it was given.

use super::*;

/// The most requests at once the setting takes: each one costs a whole window
/// of memory.
pub const MAX_PARALLEL: u32 = 8;

/// Whether a runtime of `kind` at `base` takes the setting: LM Studio (the
/// load names it), and a llama.cpp server at a loopback address (the start
/// names it, and only such a one is started from here).
pub fn takes(kind: RuntimeKind, base: &BaseUrl) -> bool {
    match kind {
        RuntimeKind::LmStudio => true,
        RuntimeKind::LlamaServer => base.loopback,
        RuntimeKind::Lemonade | RuntimeKind::Omlx | RuntimeKind::OpenAiCompat => false,
    }
}

/// The saved number as it is used: 1 unless the runtime takes the setting,
/// never above [`MAX_PARALLEL`] (the file may say anything). Pure.
pub fn of(kind: RuntimeKind, base: &BaseUrl, saved: Option<u32>) -> u32 {
    if takes(kind, base) { saved.unwrap_or(1).clamp(1, MAX_PARALLEL) } else { 1 }
}

/// The whole context and the slots to load a model with when `parallel`
/// requests are wanted and the engine takes no context above `trained_max`:
/// as many slots as keep the window a single request gets ([`load_context`]),
/// so a model with a small maximum gets fewer, and one that does not say its
/// maximum gets one. Pure.
pub fn load_shape(trained_max: Option<u64>, parallel: u32) -> (u64, u32) {
    let window = load_context(trained_max);
    let fit = trained_max.map_or(1, |max| max / window).max(1);
    let slots = u32::try_from(fit).unwrap_or(u32::MAX).min(parallel.max(1));
    (window * u64::from(slots), slots)
}

/// The window one request can rely on in a context shared by `slots`, for a
/// runtime set to `parallel`. Set to one, it is the whole context, as loaded.
/// Otherwise it is the share, but never less than a single request's usual
/// window while the context holds that much: a model the user loaded in LM
/// Studio has 4 slots unless told otherwise. Pure.
pub fn share(context: u64, slots: Option<u64>, parallel: u32) -> u64 {
    if parallel <= 1 {
        return context;
    }
    (context / slots.unwrap_or(1).max(1)).max(context.min(DEFAULT_LOAD_CONTEXT))
}

/// Save `parallel` for the runtime `id` in one read-modify-write of `path`; 1
/// is the default and drops the field, and the revision moves only on a
/// change. Refused for a number outside 1 to [`MAX_PARALLEL`], an id no
/// address record has, and a runtime that takes no such setting.
pub fn set_at(path: &std::path::Path, id: &str, parallel: u32) -> Result<(), String> {
    if !(1..=MAX_PARALLEL).contains(&parallel) {
        return Err(format!("{INVALID_RECORD}: parallel requests go from 1 to {MAX_PARALLEL}"));
    }
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let entry = settings.local_runtimes.as_mut().and_then(|list| {
            list.iter_mut().find_map(|e| match e {
                LocalRuntimeEntry::Record(r) if r.id == id => Some(r),
                _ => None,
            })
        });
        let Some(entry) = entry else { return Err(UNKNOWN_RUNTIME.to_string()) };
        let base = validate_base_url(&entry.base_url, true)?;
        if !RuntimeKind::parse(&entry.kind).is_some_and(|kind| takes(kind, &base)) {
            return Err(UNSUPPORTED_KIND.to_string());
        }
        let wanted = (parallel > 1).then_some(parallel);
        if entry.parallel != wanted {
            entry.parallel = wanted;
            settings.rev += 1;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(url: &str) -> BaseUrl {
        validate_base_url(url, true).unwrap()
    }

    #[test]
    fn only_the_kinds_started_or_loaded_with_a_number_take_one() {
        let here = base("http://127.0.0.1:8080");
        assert_eq!(of(RuntimeKind::LmStudio, &here, Some(4)), 4);
        assert_eq!(of(RuntimeKind::LlamaServer, &here, Some(4)), 4);
        assert_eq!(of(RuntimeKind::LlamaServer, &base("http://192.0.2.9:8080"), Some(4)), 1, "never started from here");
        for kind in [RuntimeKind::Lemonade, RuntimeKind::Omlx, RuntimeKind::OpenAiCompat] {
            assert_eq!(of(kind, &here, Some(4)), 1, "{kind:?}");
        }
        assert_eq!(of(RuntimeKind::LmStudio, &here, None), 1);
        assert_eq!(of(RuntimeKind::LmStudio, &here, Some(0)), 1);
        assert_eq!(of(RuntimeKind::LmStudio, &here, Some(4_000)), MAX_PARALLEL, "a hand-edited number is held to the limit");
    }

    #[test]
    fn the_context_grows_with_the_slots_and_never_past_the_models_maximum() {
        assert_eq!(load_shape(Some(262_144), 1), (32_768, 1));
        assert_eq!(load_shape(Some(262_144), 4), (131_072, 4));
        assert_eq!(load_shape(Some(80_000), 4), (65_536, 2), "two whole windows fit");
        assert_eq!(load_shape(Some(8_192), 4), (8_192, 1));
        assert_eq!(load_shape(None, 4), (32_768, 1), "an unsaid maximum is not guessed");
        assert_eq!(load_shape(Some(512), 4), (32_768, 1), "a nonsense one neither");
    }

    #[test]
    fn an_agent_is_told_its_share_of_a_shared_context() {
        assert_eq!(share(131_072, Some(4), 4), 32_768);
        assert_eq!(share(262_144, Some(4), 2), 65_536);
        assert_eq!(share(32_768, Some(4), 4), 32_768, "loaded in LM Studio with its own 4 slots");
        assert_eq!(share(8_192, Some(4), 4), 8_192);
        assert_eq!(share(131_072, Some(4), 1), 131_072, "set to one: as loaded");
        assert_eq!(share(65_536, None, 4), 65_536);
        assert_eq!(share(65_536, Some(0), 4), 65_536);
    }

    #[test]
    fn the_number_is_saved_once_listed_and_dropped_at_the_default() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let add = |kind: &str, url: &str| add_at(&path, &draft(kind, url, None, None, true).unwrap()).unwrap();
        let read = || crate::storage::read_json::<crate::schema::Settings>(&path).unwrap();
        let lm = add("lmstudio", "127.0.0.1:1234");
        assert_eq!(lm.parallel, Some(1), "the default, said for a kind that takes it");
        let generic = add("openai_compat", "127.0.0.1:8000");
        assert_eq!(generic.parallel, None);
        let rev = read().rev;

        set_at(&path, &lm.id, 4).unwrap();
        assert_eq!(read().rev, rev + 1);
        assert_eq!(list_in(&read())[0].parallel, Some(4));
        set_at(&path, &lm.id, 4).unwrap();
        assert_eq!(read().rev, rev + 1, "no change, no new revision");

        for bad in [0, MAX_PARALLEL + 1] {
            assert!(set_at(&path, &lm.id, bad).unwrap_err().starts_with(INVALID_RECORD));
        }
        assert_eq!(set_at(&path, "rt-nobody1", 2).unwrap_err(), UNKNOWN_RUNTIME);
        assert_eq!(set_at(&path, &generic.id, 2).unwrap_err(), UNSUPPORTED_KIND);
        assert_eq!(list_in(&read())[0].parallel, Some(4), "a refusal writes nothing");

        set_at(&path, &lm.id, 1).unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("parallel"));
    }
}
