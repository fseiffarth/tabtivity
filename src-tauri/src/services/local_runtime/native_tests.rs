//! The three native adapters against what the real servers answered
//! (`fixtures/`, recorded in Phase 0; `docs/context/local_runtimes.md`). A
//! synthetic body is marked as one.

use super::http_local::{test_http, Response, Target};
use super::*;
use serde_json::json;
use std::cell::Cell;
use std::rc::Rc;

fn target() -> Target {
    Target { addr: "127.0.0.1:9".to_string(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None }
}

fn reply(status: u16, body: &str) -> Result<Response, String> {
    Ok(Response { status, body: body.to_string() })
}

/// Answer the runtime's requests with `handler(method, path, body)` for the
/// life of the guard.
struct Server;

impl Server {
    fn run(handler: impl Fn(&str, &str, Option<&str>) -> Result<Response, String> + 'static) -> Server {
        test_http::set(Some(Box::new(move |_addr: &str, method: &str, path: &str, body: Option<&str>| handler(method, path, body))));
        Server
    }

    /// `(method, path, body)` of every request so far.
    fn seen(&self) -> Vec<(String, String, Option<String>)> {
        test_http::seen().into_iter().map(|(_, m, p, b)| (m, p, b)).collect()
    }

    fn posts(&self) -> Vec<(String, Option<String>)> {
        self.seen().into_iter().filter(|(m, ..)| m != "GET").map(|(_, p, b)| (p, b)).collect()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        test_http::set(None);
    }
}

fn not_found(method: &str, path: &str) -> Result<Response, String> {
    Err(format!("unexpected request {method} {path}"))
}

/// A listing body with every path of the machine it was recorded on (`<scratch>`)
/// would show up in this text.
fn json_text<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap()
}

fn assert_no_paths(text: &str) {
    for needle in ["<scratch>", "scratch", "--model", "model_path", "checkpoint", "launch_command", "llama-models"] {
        assert!(!text.contains(needle), "{needle} reached the answer: {text}");
    }
}

// ═══ llama-server ══════════════════════════════════════════════════════════

mod llama_tests {
    use crate::services::local_runtime::llama_server::{test_support, LlamaServer};
    use super::*;

    const MODEL: &str = "Qwen3-4B-Instruct-2507-Q4_K_M";

    fn runtime() -> LlamaServer {
        test_support::instant(target(), "")
    }

    /// The router answering from `listing` (one body per call, the last one
    /// repeating), `props` for `/props`.
    fn router(listing: Vec<&'static str>, props: &'static str) -> (Server, Rc<Cell<usize>>) {
        let calls = Rc::new(Cell::new(0usize));
        let counter = calls.clone();
        let server = Server::run(move |method, path, _body| match (method, path) {
            ("GET", "/v1/models") => {
                let n = counter.get();
                counter.set(n + 1);
                reply(200, listing[n.min(listing.len() - 1)])
            }
            ("GET", "/props") => reply(200, props),
            ("GET", p) if p.starts_with("/props?model=") => reply(200, fixture!("llama-server", "props_model.json")),
            ("POST", "/models/load" | "/models/unload") => reply(200, r#"{"success":true}"#),
            _ => not_found(method, path),
        });
        (server, calls)
    }

    #[test]
    fn identity_is_props_with_a_build_id_and_never_a_guess() {
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
            _ => not_found(method, path),
        });
        assert_eq!(
            runtime().probe().unwrap(),
            Answer::Known(EngineInfo { engine: "llama_server".into(), version: Some("b12952-445d5f041".into()) })
        );
        // Another server on the port: `/props` missing, or LM Studio's 200 with an error body.
        for (status, body) in [(404, fixture!("llama-server", "err_not_found.json")), (200, fixture!("lmstudio", "err_unknown_route_http200.json")), (200, "<html>")] {
            let _s = Server::run(move |_, _, _| reply(status, body));
            assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED), "{status} {body}");
        }
        let _s = Server::run(|_, _, _| Err(NOT_RUNNING.to_string()));
        assert_eq!(runtime().probe().unwrap_err(), NOT_RUNNING);
    }

    #[test]
    fn the_listing_gives_models_residency_and_no_paths() {
        let (server, _) = router(vec![fixture!("llama-server", "models_loaded.json")], fixture!("llama-server", "props_router.json"));
        let list = runtime().models_snapshot().unwrap();
        // One listing request, then the identity read that says whether it can load.
        assert_eq!(server.seen()[0], ("GET".to_string(), "/v1/models".to_string(), None));
        assert_eq!(
            list.models,
            Answer::Known(vec![RuntimeModel { id: MODEL.into(), size: Some(2_491_323_904), context_length: Some(262_144) }])
        );
        assert_eq!(list.resident, Answer::Known(vec![MODEL.to_string()]));
        assert_eq!(list.load, Answer::Known(()));
        assert_no_paths(&json_text(&list));

        let (_s, _) = router(vec![fixture!("llama-server", "models_with_cache_entry.json")], fixture!("llama-server", "props_router.json"));
        let list = runtime().models_snapshot().unwrap();
        let Answer::Known(models) = &list.models else { panic!("a listing") };
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, [MODEL, "ggml-org/tinygemma3-GGUF:Q8_0"], "an id with / and : is a valid one");
        assert_eq!(models[1].context_length, Some(131_072), "unloaded: the trained maximum");
        assert_eq!(list.resident, Answer::Known(vec![]));
        assert_no_paths(&json_text(&list));
    }

    #[test]
    fn an_id_that_fails_the_allowlist_is_hidden() {
        let body = r#"{"data":[
            {"id":"good-1","status":{"value":"unloaded"},"source":"models_dir"},
            {"id":"bad id","status":{"value":"unloaded"}},
            {"id":"../escape","status":{"value":"unloaded"}},
            {"id":"quo\"te","status":{"value":"loaded"}},
            {"id":"good-1","status":{"value":"unloaded"}}]}"#;
        let _s = Server::run(move |_, _, _| reply(200, body));
        let Answer::Known(models) = runtime().list_models().unwrap() else { panic!("a listing") };
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["good-1"]);
        assert_eq!(runtime().resident().unwrap(), Answer::Known(vec![]), "a hidden id is not resident either");
        // And a name the listing does not offer is never sent.
        assert_eq!(runtime().load("bad id").unwrap_err(), MODEL_NOT_LISTED);
        assert!(runtime().load("").unwrap_err().starts_with(MODEL_REQUIRED));
    }

    #[test]
    fn abilities_come_from_the_loaded_childs_props_only() {
        let (server, _) = router(vec![fixture!("llama-server", "models_loaded.json")], fixture!("llama-server", "props_router.json"));
        let caps = runtime().capabilities(MODEL).unwrap();
        assert_eq!(
            caps,
            Answer::Known(Capabilities { tools: Some(true), thinking: None, vision: Some(false), context_length: Some(262_144) })
        );
        assert_no_paths(&json_text(&caps));
        assert!(server.seen().iter().any(|(_, p, _)| p == &format!("/props?model={MODEL}")), "{:?}", server.seen());

        // Not loaded: the router's stub would answer, so nothing is asked and nothing guessed.
        let (server, _) = router(vec![fixture!("llama-server", "models_unloaded.json")], fixture!("llama-server", "props_router.json"));
        assert_eq!(runtime().capabilities(MODEL).unwrap(), Answer::unsupported(WHY_MODEL_NOT_LOADED));
        assert!(server.seen().iter().all(|(_, p, _)| !p.starts_with("/props")), "{:?}", server.seen());
        assert_eq!(runtime().capabilities("nope").unwrap_err(), MODEL_NOT_LISTED);
    }

    #[test]
    fn load_returns_before_the_model_is_ready_so_it_waits_for_the_state() {
        let (server, calls) = router(
            vec![
                fixture!("llama-server", "models_unloaded.json"),
                fixture!("llama-server", "models_unloaded.json"),
                fixture!("llama-server", "models_loading_or_loaded.json"),
                fixture!("llama-server", "models_loaded.json"),
            ],
            fixture!("llama-server", "props_router.json"),
        );
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::Known(()));
        assert_eq!(server.posts(), [("/models/load".to_string(), Some(format!(r#"{{"model":"{MODEL}"}}"#)))]);
        assert!(calls.get() >= 4, "it polled the listing until `loaded`: {}", calls.get());

        // Never ready within the wait: the request was taken, the state not reached.
        let (_s, _) = router(vec![fixture!("llama-server", "models_loading_or_loaded.json")], fixture!("llama-server", "props_router.json"));
        assert!(runtime().load(MODEL).unwrap_err().starts_with(NOT_SETTLED));

        // Already loaded: nothing is sent.
        let (server, _) = router(vec![fixture!("llama-server", "models_loaded.json")], fixture!("llama-server", "props_router.json"));
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::Known(()));
        assert!(server.posts().is_empty());

        // A child that died while loading (synthetic: `failed` as the docs say).
        let failed: &'static str = r#"{"data":[{"id":"Qwen3-4B-Instruct-2507-Q4_K_M","status":{"value":"unloaded","failed":true,"exit_code":1},"source":"models_dir"}]}"#;
        let (_s, _) = router(vec![fixture!("llama-server", "models_unloaded.json"), failed], fixture!("llama-server", "props_router.json"));
        assert!(runtime().load(MODEL).unwrap_err().starts_with(LOAD_FAILED));
    }

    #[test]
    fn unload_is_asynchronous_too() {
        let (server, _) = router(
            vec![
                fixture!("llama-server", "models_loaded.json"),
                fixture!("llama-server", "models_loaded.json"),
                fixture!("llama-server", "models_after_unload.json"),
            ],
            fixture!("llama-server", "props_router.json"),
        );
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        assert_eq!(server.posts(), [("/models/unload".to_string(), Some(format!(r#"{{"model":"{MODEL}"}}"#)))]);
        // The first listing after the request still says `loaded` (measured): not settled yet.
        let (_s, _) = router(vec![fixture!("llama-server", "models_loaded.json")], fixture!("llama-server", "props_router.json"));
        assert!(runtime().unload(MODEL).unwrap_err().starts_with(NOT_SETTLED));
    }

    #[test]
    fn a_server_that_is_not_a_router_still_lists_but_cannot_load_or_say_where_it_runs() {
        // A single-model server: the child's `/props` has no `role`, the listing no `status`.
        let single: &'static str = r#"{"object":"list","data":[{"id":"Qwen3-4B-Instruct-2507-Q4_K_M","object":"model","owned_by":"llamacpp","meta":{"n_ctx_train":262144}}]}"#;
        let server = Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, single),
            ("GET", "/props") => reply(200, fixture!("llama-server", "props_model.json")),
            _ => not_found(method, path),
        });
        let list = runtime().models_snapshot().unwrap();
        assert_eq!(
            list.models,
            Answer::Known(vec![RuntimeModel { id: MODEL.into(), size: None, context_length: Some(262_144) }])
        );
        assert_eq!(list.resident, Answer::unsupported(WHY_NO_RESIDENCY_API));
        assert_eq!(list.load, Answer::unsupported(WHY_NOT_ROUTER));
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::unsupported(WHY_NOT_ROUTER));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::unsupported(WHY_NOT_ROUTER));
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        assert!(server.posts().is_empty(), "nothing is loaded or unloaded without a router");
        // Its single model's abilities are `/props` itself.
        let Answer::Known(caps) = runtime().capabilities(MODEL).unwrap() else { panic!("single-model props") };
        assert_eq!(caps.tools, Some(true));
    }

    #[test]
    fn locality_needs_the_identity_and_a_local_weights_marker() {
        let (_s, _) = router(vec![fixture!("llama-server", "models_with_cache_entry.json")], fixture!("llama-server", "props_router.json"));
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::Known(Locality::Local), "models_dir");
        assert_eq!(runtime().locality("ggml-org/tinygemma3-GGUF:Q8_0").unwrap(), Answer::Known(Locality::Local), "cache");
        assert_eq!(runtime().locality("not-listed").unwrap(), Answer::Known(Locality::NotLocal("model_not_installed".into())));
        // Some other server on the port: the listing alone attests nothing.
        let listing = fixture!("llama-server", "models_loaded.json");
        let _s = Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, listing),
            ("GET", "/props") => reply(404, fixture!("llama-server", "err_not_found.json")),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        // A source this build does not know is not local weights (synthetic).
        let odd: &'static str = r#"{"data":[{"id":"m1","status":{"value":"unloaded"},"source":"remote_proxy"}]}"#;
        let _s = Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, odd),
            ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().locality("m1").unwrap(), Answer::Known(Locality::NotLocal("model_not_local".into())));
    }

    #[test]
    fn a_refused_request_names_the_status_not_the_servers_text() {
        let (_s, _) = router(vec![fixture!("llama-server", "models_unloaded.json")], fixture!("llama-server", "props_router.json"));
        let _t = Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, fixture!("llama-server", "models_unloaded.json")),
            ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
            ("POST", "/models/load") => reply(404, fixture!("llama-server", "err_load_unknown_model.json")),
            _ => not_found(method, path),
        });
        let err = runtime().load(MODEL).unwrap_err();
        assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 404 (not_found_error)"));
        assert!(!err.contains("File Not Found"));
    }

    #[test]
    fn the_endpoint_probe_posts_an_empty_object_and_reads_the_answer() {
        let server = Server::run(|method, path, _| match (method, path) {
            ("POST", "/v1/chat/completions" | "/v1/responses" | "/v1/messages" | "/infill") => {
                reply(400, fixture!("llama-server", "err_chat_empty_object.json"))
            }
            _ => not_found(method, path),
        });
        let Answer::Known(endpoints) = runtime().endpoints().unwrap() else { panic!("endpoints") };
        assert_eq!(
            endpoints,
            Endpoints { chat: EndpointState::Present, responses: EndpointState::Present, messages: EndpointState::Present, infill: EndpointState::Present }
        );
        assert!(server.seen().iter().all(|(m, _, b)| m == "POST" && b.as_deref() == Some("{}")), "never an OPTIONS");
    }
}

// ═══ LM Studio ═════════════════════════════════════════════════════════════

mod lm_studio_tests {
    use crate::services::local_runtime::lmstudio::LmStudio;
    use super::*;

    const KEY: &str = "qwen3-4b-instruct-2507";

    fn runtime() -> LmStudio {
        LmStudio::new(target(), String::new())
    }

    fn listing(body: &'static str) -> Server {
        Server::run(move |method, path, request| match (method, path) {
            ("GET", "/api/v1/models") => reply(200, body),
            ("POST", "/api/v1/models/load") => {
                assert!(request.is_some());
                reply(200, fixture!("lmstudio", "api_v1_models_load_response.json"))
            }
            ("POST", "/api/v1/models/unload") => reply(200, fixture!("lmstudio", "api_v1_models_unload_response.json")),
            _ => not_found(method, path),
        })
    }

    #[test]
    fn identity_is_the_greeting_and_there_is_no_version() {
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/lmstudio-greeting") => reply(200, fixture!("lmstudio", "lmstudio_greeting.json")),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().probe().unwrap(), Answer::Known(EngineInfo { engine: "lmstudio".into(), version: None }));
        // HTTP 200 with an error body is not an answer (measured: LM Studio's way of saying "no such route").
        let _s = Server::run(|_, _, _| reply(200, fixture!("lmstudio", "err_unknown_route_http200.json")));
        assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED));
        let _s = Server::run(|_, _, _| reply(200, r#"{"lmstudio":false}"#));
        assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED));
    }

    #[test]
    fn the_listing_gives_models_windows_and_residency() {
        let _s = listing(fixture!("lmstudio", "api_v1_models_loaded.json"));
        let list = runtime().models_snapshot().unwrap();
        assert_eq!(
            list.models,
            // The embedding model is not a chat model; the loaded window is what shows.
            Answer::Known(vec![RuntimeModel { id: KEY.into(), size: Some(2_497_281_120), context_length: Some(32_768) }])
        );
        assert_eq!(list.resident, Answer::Known(vec![KEY.to_string()]));
        assert_eq!(list.load, Answer::Known(()));

        let _s = listing(fixture!("lmstudio", "api_v1_models_unloaded.json"));
        let list = runtime().models_snapshot().unwrap();
        let Answer::Known(models) = &list.models else { panic!("a listing") };
        assert_eq!(models[0].context_length, Some(262_144), "unloaded: the trained maximum");
        assert_eq!(list.resident, Answer::Known(vec![]));
    }

    #[test]
    fn a_200_with_an_error_body_is_not_a_listing() {
        let _s = Server::run(|_, _, _| reply(200, fixture!("lmstudio", "err_unknown_route_http200.json")));
        assert!(runtime().list_models().unwrap_err().starts_with(BAD_RESPONSE));
        assert!(runtime().models_snapshot().unwrap_err().starts_with(BAD_RESPONSE));
        let _s = Server::run(|_, _, _| reply(404, fixture!("lmstudio", "err_unknown_route_http404.json")));
        assert_eq!(runtime().list_models().unwrap_err(), format!("{BAD_RESPONSE}: HTTP 404"));
    }

    #[test]
    fn abilities_are_the_listings_and_the_window_is_the_loaded_one() {
        let _s = listing(fixture!("lmstudio", "api_v1_models_loaded.json"));
        assert_eq!(
            runtime().capabilities(KEY).unwrap(),
            Answer::Known(Capabilities { tools: Some(true), thinking: None, vision: Some(false), context_length: Some(32_768) })
        );
        // Unloaded, a chat would load it at LM Studio's own default: no window is claimed.
        let _s = listing(fixture!("lmstudio", "api_v1_models_unloaded.json"));
        assert_eq!(
            runtime().capabilities(KEY).unwrap(),
            Answer::Known(Capabilities { tools: Some(true), thinking: None, vision: Some(false), context_length: None })
        );
        assert_eq!(runtime().capabilities("nope").unwrap_err(), MODEL_NOT_LISTED);
    }

    #[test]
    fn locality_is_never_local_and_asks_nothing() {
        let server = listing(fixture!("lmstudio", "api_v1_models_loaded.json"));
        assert_eq!(runtime().locality(KEY).unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        assert!(server.seen().is_empty());
    }

    #[test]
    fn load_names_a_context_and_one_slot_and_waits_for_the_answer() {
        let server = listing(fixture!("lmstudio", "api_v1_models_unloaded.json"));
        assert_eq!(runtime().load(KEY).unwrap(), Answer::Known(()));
        let posts = server.posts();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].0, "/api/v1/models/load");
        let body: serde_json::Value = serde_json::from_str(posts[0].1.as_deref().unwrap()).unwrap();
        assert_eq!(body, json!({ "model": KEY, "context_length": 32768, "parallel": 1, "echo_load_config": false }));

        // Already loaded: nothing is sent (the window the user chose is kept).
        let server = listing(fixture!("lmstudio", "api_v1_models_loaded.json"));
        assert_eq!(runtime().load(KEY).unwrap(), Answer::Known(()));
        assert!(server.posts().is_empty());

        // HTTP 200 with an error body (a route it lacks) is a failure, and the model is checked first.
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/api/v1/models") => reply(200, fixture!("lmstudio", "api_v1_models_unloaded.json")),
            _ => reply(200, fixture!("lmstudio", "err_unknown_route_http200.json")),
        });
        assert!(runtime().load(KEY).unwrap_err().starts_with(BAD_RESPONSE));
        assert_eq!(runtime().load("nope").unwrap_err(), MODEL_NOT_LISTED);
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/api/v1/models") => reply(200, fixture!("lmstudio", "api_v1_models_unloaded.json")),
            _ => reply(404, fixture!("lmstudio", "err_load_unknown_model.json")),
        });
        assert_eq!(runtime().load(KEY).unwrap_err(), format!("{BAD_RESPONSE}: HTTP 404 (model_not_found)"));
    }

    #[test]
    fn parallel_requests_load_a_window_each_and_report_one_requests_share() {
        let set_to_four = || LmStudio::new(target(), String::new()).with_parallel(4);
        let server = listing(fixture!("lmstudio", "api_v1_models_unloaded.json"));
        assert_eq!(set_to_four().load(KEY).unwrap(), Answer::Known(()));
        let body: serde_json::Value = serde_json::from_str(server.posts()[0].1.as_deref().unwrap()).unwrap();
        assert_eq!(body, json!({ "model": KEY, "context_length": 131_072, "parallel": 4, "echo_load_config": false }));

        let loaded: &'static str = r#"{"models":[{"type":"llm","key":"m-1","max_context_length":262144,"loaded_instances":[
            {"id":"m-1","config":{"context_length":131072,"parallel":4}}]}]}"#;
        let _s = listing(loaded);
        match set_to_four().capabilities("m-1").unwrap() {
            Answer::Known(caps) => assert_eq!(caps.context_length, Some(32_768), "an agent beside three others"),
            other => panic!("{other:?}"),
        }
        match set_to_four().list_models().unwrap() {
            Answer::Known(models) => assert_eq!(models[0].context_length, Some(32_768)),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_small_models_window_is_never_raised_past_its_maximum() {
        let small: &'static str = r#"{"models":[{"type":"llm","key":"tiny-1","size_bytes":10,"max_context_length":4096,"loaded_instances":[]}]}"#;
        let server = listing(small);
        runtime().load("tiny-1").unwrap();
        let body: serde_json::Value = serde_json::from_str(server.posts()[0].1.as_deref().unwrap()).unwrap();
        assert_eq!(body["context_length"], 4096);
    }

    #[test]
    fn unload_sends_the_instance_the_listing_names() {
        let server = listing(fixture!("lmstudio", "api_v1_models_loaded.json"));
        assert_eq!(runtime().unload(KEY).unwrap(), Answer::Known(()));
        let posts = server.posts();
        assert_eq!(posts, [("/api/v1/models/unload".to_string(), Some(format!(r#"{{"instance_id":"{KEY}"}}"#)))]);
        // Not loaded: LM Studio would answer 404, so nothing is sent.
        let server = listing(fixture!("lmstudio", "api_v1_models_unloaded.json"));
        assert_eq!(runtime().unload(KEY).unwrap(), Answer::Known(()));
        assert!(server.posts().is_empty());
        assert!(runtime().unload("  ").unwrap_err().starts_with(MODEL_REQUIRED));
    }

    #[test]
    fn a_missing_route_is_absent_even_with_status_200() {
        // Measured: chat, responses and messages answer `{}` with 400; `/infill` is not LM Studio's
        // and is answered with HTTP 200 and "Unexpected endpoint".
        let _s = Server::run(|method, path, _| match (method, path) {
            ("POST", "/v1/chat/completions" | "/v1/responses" | "/v1/messages") => reply(400, r#"{"error":{"message":"'messages' field is required"}}"#),
            ("POST", "/infill") => reply(200, fixture!("lmstudio", "count_tokens_min.json")),
            _ => not_found(method, path),
        });
        assert_eq!(
            runtime().endpoints().unwrap(),
            Answer::Known(Endpoints {
                chat: EndpointState::Present,
                responses: EndpointState::Present,
                messages: EndpointState::Present,
                infill: EndpointState::Absent
            })
        );
    }
}

// ═══ Lemonade ══════════════════════════════════════════════════════════════

mod lemonade_tests {
    use crate::services::local_runtime::lemonade::Lemonade;
    use super::*;

    const MODEL: &str = "Qwen3-4B-Instruct-2507-Q4_K_M";

    fn runtime() -> Lemonade {
        Lemonade::new(target(), String::new())
    }

    fn server(listing: &'static str, health: &'static str) -> Server {
        Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, listing),
            ("GET", "/v1/health") => reply(200, health),
            ("POST", "/v1/load") => reply(200, fixture!("lemonade", "v1_load_response.json")),
            ("POST", "/v1/unload") => reply(200, fixture!("lemonade", "v1_unload_named.json")),
            _ => not_found(method, path),
        })
    }

    #[test]
    fn identity_is_the_health_route_and_never_the_fake_ollama_version() {
        let s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/v1/health") => reply(200, fixture!("lemonade", "v1_health_idle.json")),
            // What Lemonade says on its Ollama-shaped route: a version no one should believe.
            ("GET", "/api/version") => reply(200, fixture!("lemonade", "api_version.json")),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().probe().unwrap(), Answer::Known(EngineInfo { engine: "lemonade".into(), version: Some("2026.49.0".into()) }));
        assert!(s.seen().iter().all(|(_, p, _)| !p.contains("/api/version")), "{:?}", s.seen());

        // A server that only has the Ollama-shaped routes is not identified as Lemonade.
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/api/version") => reply(200, fixture!("lemonade", "api_version.json")),
            ("GET", "/v1/health") => reply(404, "{}"),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED));
        let _s = Server::run(|_, _, _| reply(200, r#"{"status":"ok"}"#));
        assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED), "no version, no websocket: not Lemonade's");
    }

    #[test]
    fn the_listing_and_the_health_give_models_windows_and_residency() {
        let _s = server(fixture!("lemonade", "v1_models_loaded.json"), fixture!("lemonade", "v1_health_loaded.json"));
        let list = runtime().models_snapshot().unwrap();
        let Answer::Known(models) = &list.models else { panic!("a listing") };
        assert_eq!(models.len(), 1);
        assert_eq!((models[0].id.as_str(), models[0].context_length), (MODEL, Some(32_768)));
        assert!((2_400_000_000..2_600_000_000).contains(&models[0].size.unwrap()), "{:?}", models[0].size);
        assert_eq!(list.resident, Answer::Known(vec![MODEL.to_string()]));
        assert_eq!(list.load, Answer::Known(()));
        assert_no_paths(&json_text(&list));

        let _s = server(fixture!("lemonade", "v1_models_extra_dir.json"), fixture!("lemonade", "v1_health_idle.json"));
        let list = runtime().models_snapshot().unwrap();
        assert_eq!(list.resident, Answer::Known(vec![]));
        assert_no_paths(&json_text(&list));
    }

    #[test]
    fn only_downloaded_chat_models_with_a_valid_id_are_offered() {
        // Synthetic: a transcription model, a not-yet-downloaded one, a bad id, an unlabelled one.
        let body: &'static str = r#"{"data":[
            {"id":"chat-1","labels":["chat"],"downloaded":true},
            {"id":"whisper-1","labels":["transcription"],"downloaded":true},
            {"id":"not-yet","labels":["chat"],"downloaded":false},
            {"id":"bad id","labels":["chat"],"downloaded":true},
            {"id":"plain-1"}]}"#;
        let _s = server(body, fixture!("lemonade", "v1_health_idle.json"));
        let Answer::Known(models) = runtime().list_models().unwrap() else { panic!("a listing") };
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["chat-1", "plain-1"]);
    }

    #[test]
    fn abilities_are_the_labels_and_the_window_the_loaded_ctx_size() {
        let _s = server(fixture!("lemonade", "v1_models_loaded.json"), fixture!("lemonade", "v1_health_loaded.json"));
        assert_eq!(
            runtime().capabilities(MODEL).unwrap(),
            Answer::Known(Capabilities { tools: Some(true), thinking: None, vision: Some(false), context_length: Some(32_768) })
        );
        let _s = server(fixture!("lemonade", "v1_models_extra_dir.json"), fixture!("lemonade", "v1_health_idle.json"));
        let Answer::Known(caps) = runtime().capabilities(MODEL).unwrap() else { panic!("labels") };
        assert_eq!(caps.context_length, None, "not loaded: no window is claimed");
    }

    #[test]
    fn locality_needs_the_identity_a_local_source_and_no_cloud() {
        let _s = server(fixture!("lemonade", "v1_models_extra_dir.json"), fixture!("lemonade", "v1_health_idle.json"));
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::Known(Locality::Local));
        assert_eq!(runtime().locality("nowhere").unwrap(), Answer::Known(Locality::NotLocal("model_not_installed".into())));

        // Synthetic entries: a cloud-routed one, an unknown source, a file that is not there.
        let body: &'static str = r#"{"data":[
            {"id":"cloud-1","labels":["chat"],"downloaded":true,"source":"huggingface","cloud_provider":"someone","checkpoint_status":[{"present":true,"required":true}]},
            {"id":"proxy-1","labels":["chat"],"downloaded":true,"source":"remote_proxy","checkpoint_status":[{"present":true,"required":true}]},
            {"id":"missing-1","labels":["chat"],"downloaded":true,"source":"huggingface","checkpoint_status":[{"present":false,"required":true}]},
            {"id":"nostatus-1","labels":["chat"],"downloaded":true,"source":"huggingface"},
            {"id":"hf-1","labels":["chat"],"downloaded":true,"source":"huggingface","checkpoint_status":[{"present":true,"required":true},{"present":false,"required":false}]}]}"#;
        let _s = server(body, fixture!("lemonade", "v1_health_idle.json"));
        assert_eq!(runtime().locality("cloud-1").unwrap(), Answer::Known(Locality::NotLocal("model_not_local".into())));
        assert_eq!(runtime().locality("proxy-1").unwrap(), Answer::Known(Locality::NotLocal("model_not_local".into())));
        assert_eq!(runtime().locality("missing-1").unwrap(), Answer::Known(Locality::NotLocal("model_not_installed".into())));
        assert_eq!(runtime().locality("nostatus-1").unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        assert_eq!(runtime().locality("hf-1").unwrap(), Answer::Known(Locality::Local), "an optional file may be absent");

        // Not Lemonade on the port (no health route): the listing alone attests nothing.
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_extra_dir.json")),
            ("GET", "/v1/health") => reply(404, "{}"),
            _ => not_found(method, path),
        });
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
    }

    #[test]
    fn load_names_the_model_and_a_context_for_a_llamacpp_model() {
        let s = server(fixture!("lemonade", "v1_models_extra_dir.json"), fixture!("lemonade", "v1_health_idle.json"));
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::Known(()));
        assert_eq!(s.posts(), [("/v1/load".to_string(), Some(format!(r#"{{"ctx_size":32768,"model_name":"{MODEL}"}}"#)))]);

        // Already loaded: nothing is sent.
        let s = server(fixture!("lemonade", "v1_models_loaded.json"), fixture!("lemonade", "v1_health_loaded.json"));
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::Known(()));
        assert!(s.posts().is_empty());

        // A model of another recipe has no ctx_size to give (synthetic).
        let other: &'static str = r#"{"data":[{"id":"other-1","labels":["chat"],"recipe":"vllm","max_context_window":8192}]}"#;
        let s = server(other, fixture!("lemonade", "v1_health_idle.json"));
        runtime().load("other-1").unwrap();
        assert_eq!(s.posts(), [("/v1/load".to_string(), Some(r#"{"model_name":"other-1"}"#.to_string()))]);

        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_extra_dir.json")),
            ("GET", "/v1/health") => reply(200, fixture!("lemonade", "v1_health_idle.json")),
            ("POST", "/v1/load") => reply(404, fixture!("lemonade", "err_load_unknown_model.json")),
            _ => not_found(method, path),
        });
        let err = runtime().load(MODEL).unwrap_err();
        assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 404 (model_not_found)"));
        assert!(!err.contains("Available models"), "the server's text is not repeated");
    }

    #[test]
    fn unload_always_names_a_model() {
        let s = server(fixture!("lemonade", "v1_models_loaded.json"), fixture!("lemonade", "v1_health_loaded.json"));
        // An empty or blank name never reaches the server: it would unload every model.
        for name in ["", "   "] {
            assert!(runtime().unload(name).unwrap_err().starts_with(MODEL_REQUIRED), "{name:?}");
        }
        assert!(s.seen().is_empty(), "refused before any request: {:?}", s.seen());
        // A name the listing does not offer is refused after reading it, with nothing sent.
        assert_eq!(runtime().unload("not-listed").unwrap_err(), MODEL_NOT_LISTED);
        assert!(s.posts().is_empty());

        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        assert_eq!(s.posts(), [("/v1/unload".to_string(), Some(format!(r#"{{"model_name":"{MODEL}"}}"#)))]);

        // Not loaded: nothing is sent.
        let s = server(fixture!("lemonade", "v1_models_extra_dir.json"), fixture!("lemonade", "v1_health_idle.json"));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        assert!(s.posts().is_empty());

        // An answer that says everything was unloaded is not the model's answer.
        let _s = Server::run(|method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_loaded.json")),
            ("GET", "/v1/health") => reply(200, fixture!("lemonade", "v1_health_loaded.json")),
            ("POST", "/v1/unload") => reply(200, fixture!("lemonade", "v1_unload_empty_unloads_all.json")),
            _ => not_found(method, path),
        });
        assert!(runtime().unload(MODEL).unwrap_err().starts_with(BAD_RESPONSE));
    }

    #[test]
    fn the_endpoint_probe_reads_lemonades_clean_404() {
        let _s = Server::run(|method, path, _| match (method, path) {
            ("POST", "/v1/chat/completions" | "/v1/responses" | "/v1/messages") => reply(400, fixture!("lemonade", "err_chat_empty_body.json")),
            ("POST", "/infill") => reply(404, fixture!("lemonade", "count_tokens_min.json")),
            _ => not_found(method, path),
        });
        let Answer::Known(endpoints) = runtime().endpoints().unwrap() else { panic!("endpoints") };
        assert_eq!((endpoints.chat, endpoints.infill), (EndpointState::Present, EndpointState::Absent));
    }
}

// ═══ oMLX ══════════════════════════════════════════════════════════════════

/// Synthetic bodies, every one: the shapes are those of oMLX's source at
/// 0.8.6rc1 (`omlx/server.py`, `engine_pool.py` `get_status`), no server was
/// measured.
mod omlx_tests {
    use super::*;
    use crate::services::local_runtime::omlx::Omlx;
    use std::time::Duration;

    const MODEL: &str = "Qwen3-8B-4bit";
    const STATUS: &str = r#"{"status":"ok","version":"0.8.6rc1","uptime_seconds":12.5,"models_discovered":6,"models_loaded":1,"loaded_models":["Qwen3-8B-4bit"]}"#;

    fn runtime() -> Omlx {
        Omlx::new(target(), String::new()).with_settle(native::Pace { every: Duration::ZERO, polls: 3 })
    }

    fn model(id: &str, kind: &str, loaded: bool) -> serde_json::Value {
        json!({
            "id": id, "model_path": format!("<scratch>/models/{id}"), "source_path": null, "loaded": loaded, "is_loading": false,
            "estimated_size": 4_300_000_000u64, "distributed": false, "engine_type": "batched", "model_type": kind,
            "thinking_default": null, "source_type": "local", "max_context_window": 40_960, "is_helper": false, "is_hidden": false,
        })
    }

    /// `/v1/models/status` with the base model loaded or not, and what `/v1/models` offers.
    fn status(loaded: bool) -> String {
        let mut base = model(MODEL, "llm", loaded);
        base["thinking_default"] = json!(true);
        let mut profile = model("Qwen3-8B-4bit:fast", "llm", loaded);
        profile["source_model_id"] = json!(MODEL);
        let mut aliased = model("gemma-4-12b-it-8bit", "vlm", false);
        aliased["model_alias"] = json!("gemma");
        let mut split = model("GLM-5.2-4bit", "llm", false);
        split["distributed"] = json!(true);
        let hidden = model("a-drafter", "llm", false);
        json!({ "model_count": 7, "models": [base, aliased, split, hidden, model("bge-m3", "embedding", false), model("org/nested", "llm", false), profile] }).to_string()
    }

    fn offered() -> String {
        let ids = [MODEL, "gemma", "GLM-5.2-4bit", "bge-m3", "org/nested", "Qwen3-8B-4bit:fast", "claude-opus-slot"];
        json!({ "object": "list", "data": ids.map(|id| json!({ "id": id, "object": "model", "owned_by": "omlx" })) }).to_string()
    }

    /// The server with the base model loaded or not; `post` answers a POST.
    fn server(loaded: bool, post: impl Fn(&str) -> Result<Response, String> + 'static) -> Server {
        Server::run(move |method, path, _| match (method, path) {
            ("GET", "/api/status") => reply(200, STATUS),
            ("GET", "/v1/models") => reply(200, &offered()),
            ("GET", "/v1/models/status") => reply(200, &status(loaded)),
            ("POST", p) => post(p),
            _ => not_found(method, path),
        })
    }

    #[test]
    fn identity_is_the_status_route_and_never_a_guess() {
        let _s = server(false, |p| not_found("POST", p));
        assert_eq!(runtime().probe().unwrap(), Answer::Known(EngineInfo { engine: "omlx".into(), version: Some("0.8.6rc1".into()) }));
        for (code, body) in [(404, r#"{"detail":"Not Found"}"#), (200, r#"{"status":"ok"}"#), (200, "<html>")] {
            let _s = Server::run(move |_, _, _| reply(code, body));
            assert_eq!(runtime().probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED), "{code} {body}");
        }
        let _s = Server::run(|_, _, _| Err(NOT_RUNNING.to_string()));
        assert_eq!(runtime().probe().unwrap_err(), NOT_RUNNING);
    }

    #[test]
    fn the_listing_is_the_offered_chat_models_by_their_own_id_and_no_paths() {
        let _s = server(true, |p| not_found("POST", p));
        let list = runtime().models_snapshot().unwrap();
        let Answer::Known(models) = &list.models else { panic!("models") };
        let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
        // Not the embedding model, not what only one of the two reads has, and the aliased one by its id.
        assert_eq!(ids, [MODEL, "gemma-4-12b-it-8bit", "GLM-5.2-4bit", "org/nested", "Qwen3-8B-4bit:fast"]);
        assert_eq!((models[0].size, models[0].context_length), (Some(4_300_000_000), Some(40_960)));
        assert_eq!(list.resident, Answer::Known(vec![MODEL.into(), "Qwen3-8B-4bit:fast".into()]));
        assert_eq!(list.load, Answer::Known(()));
        assert_eq!(list.removable, Answer::unsupported(WHY_NO_DELETE_API));
        assert_no_paths(&json_text(&list));
    }

    #[test]
    fn abilities_are_what_the_listing_says_and_tools_are_not_said() {
        let _s = server(false, |p| not_found("POST", p));
        let caps = |m: &str| match runtime().capabilities(m).unwrap() {
            Answer::Known(caps) => caps,
            other => panic!("{other:?}"),
        };
        assert_eq!(caps(MODEL), Capabilities { tools: None, thinking: Some(true), vision: Some(false), context_length: Some(40_960) });
        assert_eq!(caps("gemma-4-12b-it-8bit"), Capabilities { tools: None, thinking: None, vision: Some(true), context_length: Some(40_960) });
        assert_eq!(runtime().capabilities("bge-m3").unwrap_err(), MODEL_NOT_LISTED);
    }

    #[test]
    fn a_load_names_the_model_in_the_path_and_a_profile_loads_its_base() {
        for name in [MODEL, "Qwen3-8B-4bit:fast"] {
            let s = server(false, |_| reply(200, r#"{"status":"ok","model_id":"Qwen3-8B-4bit","message":"Loaded Qwen3-8B-4bit"}"#));
            assert_eq!(runtime().load(name).unwrap(), Answer::Known(()));
            assert_eq!(s.posts(), [("/v1/models/Qwen3-8B-4bit/load".to_string(), None)]);
        }
        let s = server(true, |p| not_found("POST", p));
        assert_eq!(runtime().load("org/nested").unwrap(), Answer::unsupported(WHY_NO_LOAD_API), "its route cannot carry a slash");
        assert_eq!(runtime().load("a-drafter").unwrap_err(), MODEL_NOT_LISTED);
        assert!(runtime().load(" ").unwrap_err().starts_with(MODEL_REQUIRED));
        assert!(s.posts().is_empty());
    }

    #[test]
    fn a_refused_load_says_so_without_the_servers_text() {
        let body = r#"{"error":{"message":"<scratch>/models/x needs 80 GB","type":"server_error","param":null,"code":null}}"#;
        let _s = server(false, move |_| reply(507, body));
        assert_eq!(runtime().load(MODEL).unwrap_err(), format!("{LOAD_FAILED}: HTTP 507"));
        let _s = server(false, |_| Err("read: timed out".to_string()));
        assert!(runtime().load(MODEL).unwrap_err().starts_with(NOT_SETTLED));
        let _s = server(false, |_| reply(404, "{}"));
        assert_eq!(runtime().load(MODEL).unwrap_err(), MODEL_NOT_LISTED);
        // Listed as loaded, but its unload is queued: only the server knows.
        let _s = server(true, |_| reply(409, "{}"));
        assert_eq!(runtime().load(MODEL).unwrap_err(), format!("{LOAD_FAILED}: HTTP 409"));
        let _s = server(true, |_| reply(200, r#"{"status":"ok","message":"Already loaded"}"#));
        assert_eq!(runtime().load(MODEL).unwrap(), Answer::Known(()));
    }

    /// A server whose model leaves memory at the third read of the listing;
    /// `post` answers the unload.
    fn leaving(post: impl Fn() -> Result<Response, String> + 'static) -> Server {
        let reads = Cell::new(0usize);
        Server::run(move |method, path, _| match (method, path) {
            ("GET", "/v1/models") => reply(200, &offered()),
            ("GET", "/v1/models/status") => {
                reads.set(reads.get() + 1);
                reply(200, &status(reads.get() < 3))
            }
            ("POST", _) => post(),
            _ => not_found(method, path),
        })
    }

    #[test]
    fn an_unload_that_was_queued_is_followed_to_its_end() {
        let s = server(true, |_| reply(200, r#"{"status":"ok","model_id":"Qwen3-8B-4bit"}"#));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        assert_eq!(s.posts(), [("/v1/models/Qwen3-8B-4bit/unload".to_string(), None)]);

        let queued = r#"{"status":"unloading","model_id":"Qwen3-8B-4bit","message":"Aborting active requests before unloading"}"#;
        let _s = server(true, move |_| reply(202, queued));
        assert!(runtime().unload(MODEL).unwrap_err().starts_with(NOT_SETTLED), "still in memory after the last poll");

        let _s = leaving(move || reply(202, queued));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        // Waiting behind another model's load past the read timeout, or gone since the listing.
        let _s = leaving(|| Err("read: timed out".to_string()));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        let _s = leaving(|| reply(400, "{}"));
        assert_eq!(runtime().unload(MODEL).unwrap(), Answer::Known(()));
        let _s = server(true, |_| Err("read: timed out".to_string()));
        assert!(runtime().unload(MODEL).unwrap_err().starts_with(NOT_SETTLED));
        let _s = server(true, |_| reply(409, "{}"));
        assert!(runtime().unload(MODEL).unwrap_err().starts_with(NOT_SETTLED));
        let _s = server(true, |_| reply(404, "{}"));
        assert_eq!(runtime().unload(MODEL).unwrap_err(), MODEL_NOT_LISTED);
    }

    #[test]
    fn a_server_with_a_key_asks_for_it_on_every_read() {
        let _s = Server::run(|_, _, _| reply(401, r#"{"detail":"API key required"}"#));
        assert_eq!(runtime().list_models().unwrap_err(), NEEDS_KEY);
        assert_eq!(runtime().probe().unwrap_err(), NEEDS_KEY);
        assert_eq!(runtime().load(MODEL).unwrap_err(), NEEDS_KEY);
    }

    const HEALTH: &str = r#"{"status":"healthy","default_model":null,"engine_pool":{"model_count":7},"mcp":null,"pid":4242}"#;

    fn keyed(addr: &str) -> Omlx {
        let key = Some(super::super::process::RuntimeKey::of("sk-omlx-SECRET-42"));
        Omlx::new(Target { addr: addr.to_string(), runtime_key: key, ..target() }, String::new())
    }

    #[test]
    fn a_saved_key_is_sent_only_after_the_server_greets_as_omlx() {
        for (code, health) in [(200, HEALTH.to_string()), (503, HEALTH.replace("healthy", "loading"))] {
            let s = Server::run(move |_, path, _| match path {
                "/health" => reply(code, &health),
                "/api/status" => reply(200, STATUS),
                _ => reply(401, "{}"),
            });
            let runtime = keyed("127.0.0.1:9");
            assert!(matches!(runtime.probe().unwrap(), Answer::Known(_)));
            assert_eq!(runtime.list_models().unwrap_err(), KEY_REJECTED, "a key was sent and refused");
            let paths: Vec<String> = s.seen().into_iter().map(|(_, path, _)| path).collect();
            assert_eq!(paths, ["/health", "/api/status", "/v1/models"], "one greeting, first");
        }
        for (code, health) in [(200, "{}"), (200, "<html>"), (200, r#"{"status":"healthy"}"#), (404, HEALTH), (401, "{}")] {
            let s = Server::run(move |_, _, _| reply(code, health));
            assert_eq!(keyed("127.0.0.1:9").probe().unwrap(), Answer::unsupported(WHY_ENGINE_UNIDENTIFIED));
            assert!(keyed("127.0.0.1:9").list_models().unwrap_err().starts_with(NOT_OMLX), "{code} {health}");
            assert!(keyed("127.0.0.1:9").endpoints().unwrap_err().starts_with(NOT_OMLX));
            assert!(s.seen().iter().all(|(_, path, _)| path == "/health"), "nothing else is asked");
        }
    }

    /// The same over a real socket, where the request head can be read: another
    /// program on the port never sees the key.
    #[test]
    fn another_program_on_the_port_never_gets_the_key() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut head = Vec::new();
            let mut byte = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") && sock.read(&mut byte).unwrap() == 1 {
                head.push(byte[0]);
            }
            sock.write_all(b"HTTP/1.0 200 OK\r\n\r\n{}").unwrap();
            String::from_utf8(head).unwrap()
        });
        assert!(keyed(&addr).list_models().unwrap_err().starts_with(NOT_OMLX));
        let head = server.join().unwrap();
        assert!(head.starts_with("GET /health "), "{head}");
        assert!(!head.contains("Authorization") && !head.contains("SECRET"), "{head}");
    }

    /// A tab sends the key itself, so it is handed one only for an oMLX that
    /// greets as one, or where nobody listens.
    #[test]
    fn an_agent_tab_gets_the_key_only_for_a_server_that_greets_as_omlx() {
        use crate::services::local_runtime::omlx::vet_for_tab;
        let setting: LocalRuntimeSetting =
            serde_json::from_value(json!({ "id": "rt-omlx0002", "kind": "omlx", "base_url": "http://127.0.0.1:8000" })).unwrap();
        let record = validate_record(&setting, true).unwrap();
        let _s = Server::run(|_, _, _| reply(200, "{}"));
        assert_eq!(vet_for_tab(&record), Ok(()), "no key to hand over");
        runtime_key::set_for(&record, "sk-omlx-SECRET-42").unwrap();
        assert!(vet_for_tab(&record).unwrap_err().starts_with(NOT_OMLX));
        let _s = Server::run(|_, _, _| reply(200, HEALTH));
        assert_eq!(vet_for_tab(&record), Ok(()));
        let _s = Server::run(|_, _, _| Err(NOT_RUNNING.to_string()));
        assert_eq!(vet_for_tab(&record), Ok(()));
        runtime_key::clear(&record.id).unwrap();
    }

    #[test]
    fn it_never_claims_to_be_local_and_never_downloads_or_deletes() {
        let s = server(true, |p| not_found("POST", p));
        assert_eq!(runtime().locality(MODEL).unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        assert_eq!(runtime().locality("GLM-5.2-4bit").unwrap(), Answer::Known(Locality::NotLocal("model_not_local".into())));
        assert_eq!(runtime().pull("mlx-community/x", &mut |_| {}).unwrap(), Answer::unsupported(WHY_NO_PULL_API));
        assert_eq!(runtime().delete(MODEL).unwrap(), Answer::unsupported(WHY_NO_DELETE_API));
        assert!(s.seen().iter().all(|(_, path, _)| !path.starts_with("/admin")), "the admin API is never asked");
    }

    /// The saved key of an oMLX on this computer: sent with its requests and
    /// handed to its tabs, only at a loopback address, and gone with the runtime.
    #[test]
    fn a_saved_key_is_sent_only_to_an_omlx_on_this_computer() {
        const KEY: &str = "sk-omlx-SECRET-42";
        let record = |id: &str, kind: &str, url: &str| {
            let setting: LocalRuntimeSetting = serde_json::from_value(json!({ "id": id, "kind": kind, "base_url": url })).unwrap();
            validate_record(&setting, true).unwrap()
        };
        let here = record("rt-omlx0001", "omlx", "http://127.0.0.1:8000");
        assert_eq!(here.local_key(), None, "none saved");
        runtime_key::set_for(&here, KEY).unwrap();
        assert_eq!(here.local_key().unwrap().as_str(), KEY);
        assert_eq!(here.target().runtime_key.unwrap().as_str(), KEY);
        assert!(!format!("{:?}", here.target()).contains(KEY));
        for (kind, url) in [("omlx", "http://192.0.2.9:8000"), ("openai_compat", "http://127.0.0.1:8000")] {
            let other = record("rt-omlx0001", kind, url);
            assert_eq!(other.local_key(), None, "{kind} {url}");
            assert!(runtime_key::set_for(&other, KEY).unwrap_err().starts_with(runtime_key::KEY_REFUSED));
        }

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let info = add_at(&path, &draft("omlx", "127.0.0.1:8000", None, None, false).unwrap()).unwrap();
        assert_eq!(info.has_key, Some(false));
        let saved = || list_in(&crate::storage::read_json::<crate::schema::Settings>(&path).unwrap());
        runtime_key::set_for(&record(&info.id, "omlx", "http://127.0.0.1:8000"), KEY).unwrap();
        assert_eq!(saved()[0].has_key, Some(true));
        assert!(!json_text(&saved()).contains(KEY));
        assert!(remove_at(&path, &info.id).unwrap());
        assert!(!runtime_key::has(&info.id), "the key went with it");
        runtime_key::clear("rt-omlx0001").unwrap();
    }
}

// ═══ Through the seam ══════════════════════════════════════════════════════

#[test]
fn each_kind_picks_its_own_implementation() {
    let base = validate_base_url("127.0.0.1:9", false).unwrap();
    let s = Server::run(|method, path, _| match (method, path) {
        ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
        ("GET", "/lmstudio-greeting") => reply(200, fixture!("lmstudio", "lmstudio_greeting.json")),
        ("GET", "/v1/health") => reply(200, fixture!("lemonade", "v1_health_idle.json")),
        ("GET", "/api/status") => reply(200, r#"{"status":"ok","version":"0.8.6rc1","models_discovered":0}"#),
        _ => not_found(method, path),
    });
    let engine = |kind| match runtime_of(kind, &base, None).probe().unwrap() {
        Answer::Known(info) => info.engine,
        Answer::Unsupported(why) => why,
    };
    assert_eq!(engine(RuntimeKind::LlamaServer), "llama_server");
    assert_eq!(engine(RuntimeKind::LmStudio), "lmstudio");
    assert_eq!(engine(RuntimeKind::Lemonade), "lemonade");
    assert_eq!(engine(RuntimeKind::Omlx), "omlx");
    let before = s.seen().len();
    // The generic kind asks the listing, which this server does not have: an error, not an identity.
    assert!(runtime_of(RuntimeKind::OpenAiCompat, &base, None).probe().is_err());
    assert_eq!(s.seen().len(), before + 1);
}

#[test]
fn the_load_context_is_ollamas_pick_capped_by_the_model() {
    assert_eq!(load_context(None), 32_768);
    assert_eq!(load_context(Some(262_144)), 32_768, "never the trained maximum");
    assert_eq!(load_context(Some(8_192)), 8_192);
    assert_eq!(load_context(Some(512)), 32_768, "a nonsense maximum is not believed");
}

// ═══ Downloads and deletes (step D) ════════════════════════════════════════

mod download_tests {
    use super::*;
    use crate::services::local_runtime::lemonade::Lemonade;
    use crate::services::local_runtime::llama_server::{test_support, LlamaServer};
    use crate::services::local_runtime::lmstudio::LmStudio;
    use crate::services::local_runtime::native::{self, Pace};
    use std::cell::RefCell;

    const INSTANT: Pace = Pace { every: std::time::Duration::ZERO, polls: 6 };

    /// What a pull reported, as `(completed, total)`.
    fn collect() -> (Rc<RefCell<Vec<PullProgress>>>, impl FnMut(PullProgress)) {
        let seen = Rc::new(RefCell::new(Vec::new()));
        let sink = seen.clone();
        (seen, move |p| sink.borrow_mut().push(p))
    }

    fn paths(server: &Server) -> Vec<String> {
        server.seen().into_iter().map(|(m, p, _)| format!("{m} {p}")).collect()
    }

    // ── model references ──────────────────────────────────────────────────

    #[test]
    fn a_hub_reference_is_user_repo_with_an_optional_quant_and_nothing_else() {
        let ok = native::hf_ref("ggml-org/tinygemma3-GGUF:Q8_0").unwrap();
        assert_eq!((ok.user.as_str(), ok.repo.as_str(), ok.quant.as_deref()), ("ggml-org", "tinygemma3-GGUF", Some("Q8_0")));
        assert_eq!(ok.text(), "ggml-org/tinygemma3-GGUF:Q8_0");
        assert_eq!(ok.repo_id(), "ggml-org/tinygemma3-GGUF");
        assert_eq!(native::hf_ref("  user/repo.v2  ").unwrap().text(), "user/repo.v2");
        let long = format!("u/{}", "r".repeat(300));
        for bad in [
            "", "   ", "repo", "a/b/c", "/repo", "user/", "user/repo:", "user/repo:a:b", "user/repo:a b", "a b/c", "user/../x", "user/re..po", ".hidden/x", "-x/y",
            "https://huggingface.co/user/repo", "user/repo?x=1", "user/repo#x", "user/repo\nx", "us\u{e9}r/repo", long.as_str(),
        ] {
            let err = native::hf_ref(bad).unwrap_err();
            assert!(err.starts_with(INVALID_MODEL_REF), "{bad:?}: {err}");
        }
        assert_eq!(native::catalog_name("Qwen3-0.6B-GGUF").unwrap(), "Qwen3-0.6B-GGUF");
        assert_eq!(native::catalog_name("user.Phi-4-Mini-GGUF").unwrap(), "user.Phi-4-Mini-GGUF");
        for bad in ["", "a/b", "a b", "../x", "a?b", "-x"] {
            assert!(native::catalog_name(bad).unwrap_err().starts_with(INVALID_MODEL_REF), "{bad:?}");
        }
        assert!(native::job_id_ok("job_a372b1af5a") && !native::job_id_ok("../x") && !native::job_id_ok("") && !native::job_id_ok("a/b"));
    }

    // ── llama-server ───────────────────────────────────────────────────────

    mod llama {
        use super::*;

        fn runtime() -> LlamaServer {
            test_support::instant(target(), "")
        }

        /// A router whose event stream is `events`, answering `POST /models` with the recorded body.
        fn router(events: String) -> Server {
            Server::run(move |method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
                ("GET", "/models/sse") => reply(200, &events),
                ("POST", "/models") => reply(200, fixture!("llama-server", "pull_response.json")),
                _ => not_found(method, path),
            })
        }

        const FINISHED: &str = "data: {\"model\":\"ggml-org/tinygemma3-GGUF\",\"event\":\"download_finished\",\"data\":{}}\n\n";

        /// The recorded stream of a pull plus the documented end event (the recording was cut at 6 KB before the
        /// download finished, so its last line is a partial one).
        fn recorded_then(end: &str) -> String {
            format!("{}\n{end}", fixture!("llama-server", "models_sse_pull.txt").trim_end())
        }

        #[test]
        fn a_pull_opens_the_stream_first_posts_the_reference_and_follows_the_recorded_events() {
            let s = router(recorded_then(FINISHED));
            let (seen, mut sink) = collect();
            assert_eq!(runtime().pull("ggml-org/tinygemma3-GGUF", &mut sink).unwrap(), Answer::Known(()));
            assert_eq!(paths(&s), ["GET /props", "GET /models/sse", "POST /models"], "the stream is open before the download starts");
            assert_eq!(s.posts(), [("/models".to_string(), Some(r#"{"model":"ggml-org/tinygemma3-GGUF"}"#.to_string()))]);
            let seen = seen.borrow();
            assert!(!seen.is_empty() && seen.iter().all(|p| p.status == "downloading"));
            // Both files of the repo are summed; the last whole line of the recording.
            let last = seen.last().unwrap();
            assert_eq!(last.total, Some(1_039_072 + 47_227_552));
            assert_eq!(last.completed, Some(99_283 + 5_360_434));
            assert!(seen.windows(2).all(|w| w[0].completed <= w[1].completed), "never goes backwards");
        }

        #[test]
        fn another_models_events_are_not_this_downloads() {
            let other = recorded_then("").replace("ggml-org/tinygemma3-GGUF", "someone/else");
            let s = router(format!("{other}{FINISHED}"));
            let (seen, mut sink) = collect();
            assert_eq!(runtime().pull("ggml-org/tinygemma3-GGUF", &mut sink).unwrap(), Answer::Known(()));
            assert!(seen.borrow().is_empty(), "someone else's progress is not shown");
            drop(s);
        }

        #[test]
        fn a_quant_is_asked_for_and_its_events_match_the_repo() {
            let events = recorded_then("").replace("ggml-org/tinygemma3-GGUF", "ggml-org/tinygemma3-GGUF:Q8_0") + &FINISHED.replace("tinygemma3-GGUF", "tinygemma3-GGUF:Q8_0");
            let s = router(events);
            let (seen, mut sink) = collect();
            assert_eq!(runtime().pull("ggml-org/tinygemma3-GGUF:Q8_0", &mut sink).unwrap(), Answer::Known(()));
            assert_eq!(s.posts()[0].1.as_deref(), Some(r#"{"model":"ggml-org/tinygemma3-GGUF:Q8_0"}"#));
            assert!(!seen.borrow().is_empty());
        }

        #[test]
        fn a_download_is_followed_for_a_bounded_time_even_while_events_keep_coming() {
            // Events that never end this download (another model's) keep the stream from going idle:
            // the total bound ends it, as a load's polls end, and frees the runtime's one job.
            let other = recorded_then("").replace("ggml-org/tinygemma3-GGUF", "someone/else");
            let _s = router(format!("{other}{FINISHED}"));
            use std::time::Duration;
            let bounded = test_support::instant(target(), "").with_settle(crate::services::local_runtime::llama_server::Settle {
                every: Duration::ZERO,
                load_polls: 3,
                unload_polls: 3,
                idle: Duration::from_secs(1),
                total: Duration::ZERO,
            });
            let err = bounded.pull("ggml-org/tinygemma3-GGUF", &mut |_| {}).unwrap_err();
            assert!(err.starts_with(NOT_SETTLED), "{err}");
        }

        #[test]
        fn a_failed_download_and_a_silent_stream_are_told_apart() {
            let _s = router(recorded_then(r#"data: {"model":"ggml-org/tinygemma3-GGUF","event":"download_failed","data":{"error":"disk full at /home/x"}}"#));
            let err = runtime().pull("ggml-org/tinygemma3-GGUF", &mut |_| {}).unwrap_err();
            assert!(err.starts_with(PULL_FAILED) && !err.contains("disk full"), "{err}: the server's own text is not repeated");
            // The stream ends (or goes quiet) with no end event: read the list again.
            let _s = router(recorded_then(""));
            assert!(runtime().pull("ggml-org/tinygemma3-GGUF", &mut |_| {}).unwrap_err().starts_with(NOT_SETTLED));
            // The status leaving `downloading` is the end too.
            let _s = router(recorded_then(r#"data: {"model":"ggml-org/tinygemma3-GGUF","event":"model_status","data":{"status":"unloaded"}}"#));
            assert_eq!(runtime().pull("ggml-org/tinygemma3-GGUF", &mut |_| {}).unwrap(), Answer::Known(()));
            // A rejected start is an error and no stream is followed.
            let _s = Server::run(|method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
                ("GET", "/models/sse") => reply(200, ""),
                ("POST", "/models") => reply(400, fixture!("llama-server", "err_pull_invalid.json")),
                _ => not_found(method, path),
            });
            let err = runtime().pull("a/b", &mut |_| {}).unwrap_err();
            assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 400 (invalid_request_error)"));
        }

        #[test]
        fn a_bad_reference_or_a_server_that_is_not_a_router_sends_nothing_to_download() {
            let s = router(String::new());
            for bad in ["not a repo", "a/b/c", "", "x/y:", "../x/y"] {
                assert!(runtime().pull(bad, &mut |_| {}).unwrap_err().starts_with(INVALID_MODEL_REF), "{bad:?}");
            }
            assert!(s.seen().is_empty(), "{:?}", s.seen());
            let _single = Server::run(|method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, r#"{"build_info":"b1-x","default_generation_settings":{"n_ctx":4096}}"#),
                _ => not_found(method, path),
            });
            assert_eq!(runtime().pull("a/b", &mut |_| {}).unwrap(), Answer::unsupported(WHY_NOT_ROUTER));
        }

        fn with_cache_entry() -> Server {
            Server::run(|method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
                ("GET", "/v1/models") => reply(200, fixture!("llama-server", "models_with_cache_entry.json")),
                ("DELETE", "/models?model=ggml-org/tinygemma3-GGUF:Q8_0") => reply(200, fixture!("llama-server", "models_delete_cache_success.json")),
                ("DELETE", p) if p.starts_with("/models?model=") => reply(500, fixture!("llama-server", "models_delete_query.json")),
                _ => not_found(method, path),
            })
        }

        #[test]
        fn a_cache_model_is_deleted_by_query_string_and_a_models_dir_file_is_not_removable() {
            let s = with_cache_entry();
            assert_eq!(runtime().delete("ggml-org/tinygemma3-GGUF:Q8_0").unwrap(), Answer::Known(()));
            assert!(s.seen().contains(&("DELETE".to_string(), "/models?model=ggml-org/tinygemma3-GGUF:Q8_0".to_string(), None)), "the model rides in the query, no body");
            let s = with_cache_entry();
            assert_eq!(runtime().delete("Qwen3-4B-Instruct-2507-Q4_K_M").unwrap(), Answer::unsupported(WHY_NOT_REMOVABLE));
            assert!(s.seen().iter().all(|(m, ..)| m != "DELETE"), "a file of --models-dir is never asked to be removed");
            assert_eq!(runtime().delete("nope").unwrap_err(), MODEL_NOT_LISTED);
            assert!(runtime().delete(" ").unwrap_err().starts_with(MODEL_REQUIRED));
        }

        #[test]
        fn a_refused_delete_is_an_error_without_the_servers_words() {
            let _s = Server::run(|method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, fixture!("llama-server", "props_router.json")),
                ("GET", "/v1/models") => reply(200, fixture!("llama-server", "models_with_cache_entry.json")),
                ("DELETE", _) => reply(500, fixture!("llama-server", "models_delete_unknown.json")),
                _ => not_found(method, path),
            });
            let err = runtime().delete("ggml-org/tinygemma3-GGUF:Q8_0").unwrap_err();
            assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 500 (server_error)"));
        }

        #[test]
        fn the_snapshot_names_the_models_delete_works_on() {
            let _s = with_cache_entry();
            let list = runtime().models_snapshot().unwrap();
            assert_eq!(list.removable, Answer::Known(vec!["ggml-org/tinygemma3-GGUF:Q8_0".to_string()]));
            let _single = Server::run(|method, path, _| match (method, path) {
                ("GET", "/props") => reply(200, r#"{"build_info":"b1-x","default_generation_settings":{"n_ctx":4096}}"#),
                ("GET", "/v1/models") => reply(200, r#"{"data":[{"id":"m"}]}"#),
                _ => not_found(method, path),
            });
            assert_eq!(runtime().models_snapshot().unwrap().removable, Answer::unsupported(WHY_NOT_ROUTER));
        }
    }

    // ── LM Studio ──────────────────────────────────────────────────────────

    mod lm_studio {
        use super::*;

        fn runtime() -> LmStudio {
            LmStudio::new(target(), String::new()).with_pace(INSTANT)
        }

        fn downloads(statuses: Vec<&'static str>) -> Server {
            let at = Rc::new(Cell::new(0usize));
            Server::run(move |method, path, _| match (method, path) {
                ("POST", "/api/v1/models/download") => reply(200, fixture!("lmstudio", "api_v1_models_download_response.json")),
                ("GET", "/api/v1/models/download/status/job_a372b1af5a") => {
                    let n = at.get();
                    at.set(n + 1);
                    reply(200, statuses[n.min(statuses.len() - 1)])
                }
                _ => not_found(method, path),
            })
        }

        #[test]
        fn a_download_builds_the_hub_address_itself_and_follows_the_job_to_completed() {
            let s = downloads(vec![fixture!("lmstudio", "api_v1_models_download_status.json"), fixture!("lmstudio", "api_v1_models_download_status_done.json")]);
            let (seen, mut sink) = collect();
            assert_eq!(runtime().pull("unsloth/Qwen3-0.6B-GGUF:Q8_0", &mut sink).unwrap(), Answer::Known(()));
            assert_eq!(
                s.posts(),
                [("/api/v1/models/download".to_string(), Some(r#"{"model":"https://huggingface.co/unsloth/Qwen3-0.6B-GGUF","quantization":"Q8_0"}"#.to_string()))]
            );
            assert_eq!(paths(&s)[1..], ["GET /api/v1/models/download/status/job_a372b1af5a", "GET /api/v1/models/download/status/job_a372b1af5a"]);
            let seen = seen.borrow();
            assert_eq!(seen.iter().map(|p| (p.completed, p.total)).collect::<Vec<_>>(), [(None, Some(48_266_624)), (Some(3_952_979), Some(48_266_624))]);
        }

        #[test]
        fn without_a_quant_the_body_names_only_the_repo() {
            let s = downloads(vec![fixture!("lmstudio", "api_v1_models_download_status_done.json")]);
            runtime().pull("user/repo", &mut |_| {}).unwrap();
            assert_eq!(s.posts()[0].1.as_deref(), Some(r#"{"model":"https://huggingface.co/user/repo"}"#));
        }

        #[test]
        fn a_failed_stalled_or_unknown_download_is_told_without_the_servers_text() {
            let _s = downloads(vec![r#"{"job_id":"job_a372b1af5a","status":"failed"}"#]);
            assert!(runtime().pull("u/r", &mut |_| {}).unwrap_err().starts_with(PULL_FAILED));
            let _s = downloads(vec![fixture!("lmstudio", "api_v1_models_download_status.json")]);
            assert!(runtime().pull("u/r", &mut |_| {}).unwrap_err().starts_with(NOT_SETTLED), "bounded: never held forever");
            let _s = Server::run(|method, path, _| match (method, path) {
                ("POST", "/api/v1/models/download") => reply(404, fixture!("lmstudio", "err_download_unknown.json")),
                _ => not_found(method, path),
            });
            assert_eq!(runtime().pull("u/r", &mut |_| {}).unwrap_err(), format!("{BAD_RESPONSE}: HTTP 404 (model_not_found)"));
            // A job id that is not a plain token never reaches a path.
            let s = Server::run(|method, path, _| match (method, path) {
                ("POST", "/api/v1/models/download") => reply(200, r#"{"job_id":"../../x","status":"downloading"}"#),
                _ => not_found(method, path),
            });
            assert!(runtime().pull("u/r", &mut |_| {}).unwrap_err().starts_with(BAD_RESPONSE));
            assert_eq!(s.seen().len(), 1);
        }

        #[test]
        fn a_bad_reference_sends_nothing_and_there_is_no_delete() {
            let s = downloads(vec![]);
            for bad in ["https://huggingface.co/u/r", "u", "u/r:", "u/r/x", ""] {
                assert!(runtime().pull(bad, &mut |_| {}).unwrap_err().starts_with(INVALID_MODEL_REF), "{bad:?}");
            }
            assert!(s.seen().is_empty());
            assert_eq!(runtime().delete("x").unwrap(), Answer::unsupported(WHY_NO_DELETE_API));
            let _s = Server::run(|_, path, _| if path == "/api/v1/models" { reply(200, fixture!("lmstudio", "api_v1_models_loaded.json")) } else { reply(404, "") });
            assert_eq!(runtime().models_snapshot().unwrap().removable, Answer::unsupported(WHY_NO_DELETE_API));
        }
    }

    // ── Lemonade ───────────────────────────────────────────────────────────

    mod lemonade {
        use super::*;

        fn runtime() -> Lemonade {
            Lemonade::new(target(), String::new()).with_pace(INSTANT)
        }

        fn pulls(downloads: Vec<&'static str>) -> Server {
            let at = Rc::new(Cell::new(0usize));
            Server::run(move |method, path, _| match (method, path) {
                ("POST", "/v1/pull") => reply(200, fixture!("lemonade", "v1_pull_job_response.json")),
                ("GET", "/v1/downloads") => {
                    let n = at.get();
                    at.set(n + 1);
                    reply(200, downloads[n.min(downloads.len() - 1)])
                }
                ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_after_pull.json")),
                _ => not_found(method, path),
            })
        }

        #[test]
        fn a_pull_starts_a_streamed_job_and_follows_the_downloads_list_to_complete() {
            let s = pulls(vec![fixture!("lemonade", "v1_downloads.json"), fixture!("lemonade", "v1_downloads_done.json")]);
            let (seen, mut sink) = collect();
            assert_eq!(runtime().pull("Qwen3-0.6B-GGUF", &mut sink).unwrap(), Answer::Known(()));
            assert_eq!(s.posts(), [("/v1/pull".to_string(), Some(r#"{"model_name":"Qwen3-0.6B-GGUF","stream":true,"subscribe":false}"#.to_string()))]);
            assert_eq!(paths(&s), ["POST /v1/pull", "GET /v1/downloads", "GET /v1/downloads"]);
            assert_eq!(
                seen.borrow().iter().map(|p| (p.completed, p.total)).collect::<Vec<_>>(),
                [(Some(0), None), (Some(42_589_827), Some(382_157_232))],
                "the job snapshot, then the first poll; the finished poll ends it"
            );
        }

        #[test]
        fn a_job_that_left_the_list_is_judged_by_the_listing() {
            let _s = pulls(vec!["[]"]);
            assert_eq!(runtime().pull("Qwen3-0.6B-GGUF", &mut |_| {}).unwrap(), Answer::Known(()), "downloaded models list it");
            let _s = pulls(vec!["[]"]);
            assert!(runtime().pull("Not-There-GGUF", &mut |_| {}).unwrap_err().starts_with(NOT_SETTLED));
        }

        #[test]
        fn a_stopped_stalled_or_unknown_pull_is_told_without_the_servers_text() {
            let _s = pulls(vec![r#"[{"id":"model:Qwen3-0.6B-GGUF","running":false,"complete":false,"status":"failed"}]"#]);
            assert!(runtime().pull("Qwen3-0.6B-GGUF", &mut |_| {}).unwrap_err().starts_with(PULL_FAILED));
            let _s = pulls(vec![fixture!("lemonade", "v1_downloads.json")]);
            assert!(runtime().pull("Qwen3-0.6B-GGUF", &mut |_| {}).unwrap_err().starts_with(NOT_SETTLED));
            let _s = Server::run(|method, path, _| match (method, path) {
                ("POST", "/v1/pull") => reply(400, fixture!("lemonade", "err_pull_unknown.json")),
                _ => not_found(method, path),
            });
            let err = runtime().pull("nope", &mut |_| {}).unwrap_err();
            assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 400 (unknown_model)"));
            assert!(!err.contains("namespace"));
        }

        #[test]
        fn a_bad_name_sends_nothing() {
            let s = pulls(vec![]);
            for bad in ["", "a/b", "a b", "../x"] {
                assert!(runtime().pull(bad, &mut |_| {}).unwrap_err().starts_with(INVALID_MODEL_REF), "{bad:?}");
            }
            assert!(s.seen().is_empty());
        }

        fn with_models() -> Server {
            Server::run(|method, path, _| match (method, path) {
                ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_after_pull.json")),
                ("GET", "/v1/health") => reply(200, fixture!("lemonade", "v1_health_idle.json")),
                ("POST", "/v1/delete") => reply(200, fixture!("lemonade", "v1_delete_response.json")),
                _ => not_found(method, path),
            })
        }

        #[test]
        fn a_hub_model_is_deleted_by_name_and_a_file_the_user_pointed_at_never_is() {
            let s = with_models();
            assert_eq!(runtime().delete("Qwen3-0.6B-GGUF").unwrap(), Answer::Known(()));
            assert_eq!(s.posts(), [("/v1/delete".to_string(), Some(r#"{"model_name":"Qwen3-0.6B-GGUF"}"#.to_string()))]);
            let s = with_models();
            assert_eq!(runtime().delete("Qwen3-4B-Instruct-2507-Q4_K_M").unwrap(), Answer::unsupported(WHY_NOT_REMOVABLE));
            assert!(s.posts().is_empty());
            assert_eq!(runtime().delete("nope").unwrap_err(), MODEL_NOT_LISTED);
            let list = runtime().models_snapshot().unwrap();
            assert_eq!(list.removable, Answer::Known(vec!["Qwen3-0.6B-GGUF".to_string()]));
        }

        #[test]
        fn a_refused_delete_is_an_error_not_a_success() {
            let _s = Server::run(|method, path, _| match (method, path) {
                ("GET", "/v1/models") => reply(200, fixture!("lemonade", "v1_models_after_pull.json")),
                ("POST", "/v1/delete") => reply(422, fixture!("lemonade", "err_delete_unknown.json")),
                _ => not_found(method, path),
            });
            assert_eq!(runtime().delete("Qwen3-0.6B-GGUF").unwrap_err(), format!("{BAD_RESPONSE}: HTTP 422"));
        }
    }
}
