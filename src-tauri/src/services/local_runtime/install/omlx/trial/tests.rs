use super::*;

fn listener() -> (TcpListener, SocketAddr) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    (listener, addr)
}

fn group(cmd: &mut Command) -> TrialChild {
    TrialChild(Some(cmd.process_group(0).spawn().unwrap()))
}

#[test]
fn managed_omlx_trial_reserves_the_port_and_reaps_its_child() {
    let (listener, addr) = listener();
    assert_eq!(TcpListener::bind(addr).unwrap_err().kind(), ErrorKind::AddrInUse);
    let mut child = group(
        Command::new("/bin/sleep")
            .arg("30")
            .stdin(Stdio::from(OwnedFd::from(listener))),
    );
    let pid = child.0.as_ref().unwrap().id();
    let cancel = AtomicBool::new(true);
    assert!(readiness(addr, &child, pid, &process::RuntimeKey::of("fake"), &[], &cancel).is_err());
    assert!(!child.exited());
    child.stop().unwrap();
    assert!(child.0.is_none());
    // Not at once: a program another test starts holds a copy of the socket
    // until it execs, and a parallel test can be handed the freed port. Both
    // pass within milliseconds; a server left behind keeps it.
    let deadline = Instant::now() + Duration::from_secs(5);
    while let Err(error) = TcpListener::bind(addr) {
        assert_eq!(error.kind(), ErrorKind::AddrInUse);
        assert!(Instant::now() < deadline, "the port is still held");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Read one request's headers. TCP can split them across reads.
fn headers(client: &mut TcpStream) -> String {
    client.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
    let mut input = Vec::new();
    let mut byte = [0];
    while !input.ends_with(b"\r\n\r\n") {
        assert_eq!(client.read(&mut byte).unwrap(), 1, "missing headers");
        input.push(byte[0]);
    }
    String::from_utf8(input).unwrap()
}

#[test]
fn managed_omlx_trial_rejects_mismatched_pid_before_using_the_key() {
    let (listener, addr) = listener();
    let child = group(Command::new("/bin/sleep").arg("30"));
    let server = std::thread::spawn(move || {
        let (mut client, _) = listener.accept().unwrap();
        let text = headers(&mut client);
        assert!(text.starts_with("GET /health HTTP/1.1"));
        assert!(!text.contains("Authorization"));
        client
            .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"status\":\"healthy\",\"pid\":0}")
            .unwrap();
    });
    let pid = child.0.as_ref().unwrap().id();
    let key = process::RuntimeKey::of("fake");
    let result = readiness(addr, &child, pid, &key, &[], &AtomicBool::new(false));
    server.join().unwrap();
    assert!(result.unwrap_err().contains("unexpected oMLX listener PID"));
}

#[test]
fn managed_omlx_trial_cancels_while_a_request_is_unanswered() {
    // The listener's backlog accepts the connection; nobody ever answers.
    let (_listener, addr) = listener();
    let child = group(Command::new("/bin/sleep").arg("30"));
    let pid = child.0.as_ref().unwrap().id();
    let cancel = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let wait = scope.spawn(|| readiness(addr, &child, pid, &process::RuntimeKey::of("fake"), &[], &cancel));
        std::thread::sleep(Duration::from_millis(300));
        let asked = Instant::now();
        cancel.store(true, Ordering::Release);
        assert!(wait.join().unwrap().is_err());
        assert!(asked.elapsed() < EXCHANGE_LIMIT / 2, "waited out the whole request");
    });
}

#[test]
fn managed_omlx_stop_asks_first_and_takes_the_whole_group() {
    let dir = tempfile::tempdir().unwrap();
    let ready = dir.path().join("ready");
    let asked = dir.path().join("asked");
    // A leader that shuts down cleanly when asked, beside a child that
    // ignores the request. The child holds our pipe: it ends when both have.
    let script = r#"
(trap '' TERM; while :; do sleep 1; done) &
trap 'echo clean > "$2"; exit 0' TERM
echo up > "$1"
while :; do sleep 0.05; done
"#;
    let mut leader = Command::new("/bin/sh");
    leader.args(["-c", script, "sh"]).args([&ready, &asked]).stdout(Stdio::piped());
    let mut child = group(&mut leader);
    let mut pipe = child.0.as_mut().unwrap().stdout.take().unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready.exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    child.stop().unwrap();
    assert!(asked.exists(), "killed without being asked");
    // Blocks for good if the group's other member survived.
    let (done, ended) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = pipe.read_to_end(&mut Vec::new());
        let _ = done.send(());
    });
    assert!(ended.recv_timeout(Duration::from_secs(20)).is_ok(), "a descendant outlived the stop");
}

#[test]
fn managed_omlx_status_is_answered_during_a_start_or_trial() {
    let _starting = lifecycle();
    let (done, answered) = std::sync::mpsc::channel();
    std::thread::spawn(move || done.send(owns_any()));
    assert_eq!(answered.recv_timeout(Duration::from_secs(20)), Ok(false));
}

#[test]
fn managed_omlx_verification_command_is_cancelled_and_bounded() {
    let sleeper = || {
        let mut cmd = Command::new("/bin/sleep");
        cmd.arg("30");
        cmd
    };
    let (go, cancelled) = (AtomicBool::new(false), AtomicBool::new(true));
    let begun = Instant::now();
    assert!(succeeds(sleeper(), START_LIMIT, &cancelled).is_err());
    assert!(succeeds(sleeper(), Duration::from_millis(100), &go).is_err());
    assert!(begun.elapsed() < Duration::from_secs(20));
    assert_eq!(succeeds(Command::new("true"), START_LIMIT, &go), Ok(true));
    assert_eq!(succeeds(Command::new("false"), START_LIMIT, &go), Ok(false));
}

#[test]
fn managed_omlx_lists_exactly_the_verified_models() {
    let models = [Path::new("store").join("a"), Path::new("store").join("b")];
    let listed = |ids: &[&str]| {
        let data: Vec<_> = ids.iter().map(|id| serde_json::json!({"id": id})).collect();
        verify_models(&serde_json::json!({"data": data}), &models)
    };
    listed(&["b", "a"]).unwrap();
    for wrong in [&["a"][..], &["a", "b", "c"], &["a", "b", "b"], &["a", "c"]] {
        assert!(listed(wrong).is_err());
    }
    assert!(verify_models(&serde_json::json!({}), &[]).is_err());

    let empty = Path::new("home").join("models");
    assert_eq!(model_dirs(&[], &empty).unwrap(), empty.as_os_str());
    let joined = model_dirs(&models, &empty).unwrap().into_string().unwrap();
    assert_eq!(joined.split(',').map(PathBuf::from).collect::<Vec<_>>(), models);
    assert!(model_dirs(&[Path::new("a,b").join("model")], &empty).is_err());
}

#[test]
fn managed_omlx_fence_shows_the_models_read_only() {
    use crate::services::{agent_fence, install_fence};
    let state = Path::new("/Users/me/state");
    let work = state.join(".omlx-trial-1-abc");
    let stage = state.join("local-runtimes").join("install").join(".omlx-stage-abcdef");
    let run = ProbeRun::at(stage.clone(), state, Path::new("/Users/me"), &work, &work);
    let inputs = install_fence::probe_seatbelt_inputs(&run, Vec::new(), Vec::new(), &[], None);
    let instance = state.join("local-runtimes").join("managed-omlx").join("rt-test1");
    let model = instance.join("models").join("Qwen \"x\"");
    let base = agent_fence::sandbox_exec_profile(&inputs);
    let profile = with_models(&base, state, std::slice::from_ref(&model)).unwrap();
    let rule = |verb: &str, filter: &str, path: &Path| {
        let quoted = agent_fence::sbpl_string(path.to_str().unwrap());
        profile.rfind(&format!("({verb} ({filter} {quoted}))"))
    };
    // The last matching rule wins: hidden state first, then what is shown.
    let hidden = rule("deny file-read* file-write*", "subpath", state).unwrap();
    assert!(rule("allow file-read*", "subpath", &model).unwrap() > hidden);
    assert!(rule("allow file-read*", "subpath", &stage).unwrap() > hidden);
    assert!(rule("allow file-read* file-write*", "subpath", &work).unwrap() > hidden);
    // Nothing else of the store is opened, and nothing but its home written.
    for dir in [state.to_owned(), instance.clone(), instance.join("models")] {
        assert!(rule("allow file-read-metadata", "literal", &dir).unwrap() > hidden);
        assert!(rule("allow file-read*", "subpath", &dir).is_none());
    }
    let writes: Vec<_> = profile[hidden..].lines().filter(|l| l.starts_with("(allow") && l.contains("write")).collect();
    assert_eq!(writes.len(), 1, "{writes:?}");
    assert_eq!(profile.lines().filter(|line| line.contains("Users/me/state\"") && line.contains("allow file-read* ")).count(), 0);
}

#[test]
fn managed_omlx_start_accepts_only_the_makers_signature() {
    let stage = Path::new("stage");
    let cmd = codesign_command(stage);
    let args: Vec<_> = cmd.get_args().map(|arg| arg.to_str().unwrap()).collect();
    assert_eq!(args[..3], ["--verify", "--deep", "--strict"]);
    // Any registered Apple developer satisfies the anchor alone.
    for part in ["-R=identifier \"app.omlx\"", "anchor apple generic", "[subject.OU] = \"PSK5Q5T46L\""] {
        assert!(args[3].contains(part), "{part}");
    }
    assert_eq!(Path::new(args[4]), stage.join("oMLX.app"));
    assert_eq!(args.len(), 5);
}

#[test]
fn managed_omlx_crashed_server_gives_up_the_window_lease() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path();
    let path = crate::services::process_lease::path_in(state, "managed-omlx");
    let free = || crate::storage::FileLock::try_exclusive(&path).unwrap().is_some();
    let lease = super::super::Lease::claim(state).unwrap();
    assert!(!free());
    let child = group(&mut Command::new("true"));
    let deadline = Instant::now() + Duration::from_secs(20);
    while !child.exited() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    let work = managed_omlx::run_dir_in(state, WORK_PREFIX).unwrap();
    let home = work.path().to_owned();
    *OWNED.lock().unwrap() = Some((
        state.to_owned(),
        "rt-test1".into(),
        Owned {
            child,
            _listener: listener().0,
            _work: work,
            _lease: lease,
        },
    ));
    assert!(!owns_any());
    assert!(free());
    assert!(!home.exists());
}

/// The interpreter these tests stand in for the bundled one with, if any.
fn python() -> Option<Command> {
    let ok = Command::new("python3").args(["-c", "import socket"]).output().is_ok_and(|out| out.status.success());
    if !ok {
        eprintln!("no python3 here: the bootstrap is not exercised");
    }
    ok.then(|| Command::new("python3"))
}

/// A package with the parts of omlx 0.8.8's `cli` and `server` the bootstrap
/// and the health exchange touch (`_bind_socket(config)`, `main()`, the three
/// routes, the bearer check, `--model-dir` split at commas). The real server
/// needs a Mac. `body` runs in place of the server when given.
fn package(dir: &Path, body: Option<&str>) {
    let server = r#"
    class Config:
        host = args["--host"]
        port = int(args["--port"])
    listener = _bind_socket(Config)
    assert os.path.samestat(os.fstat(0), os.stat(os.devnull)), "stdin still the listener"
    settings = json.load(open(os.path.join(args["--base-path"], "settings.json")))
    assert settings["logging"]["save_to_disk"] is False
    key = os.environ["OMLX_API_KEY"]
    assert key not in " ".join(sys.argv)
    ids = [os.path.basename(d) for d in args["--model-dir"].split(",") if os.path.exists(os.path.join(d, "config.json"))]
    routes = {
        "/health": {"status": "healthy", "pid": os.getpid()},
        "/api/status": {"version": VERSION},
        "/v1/models": {"data": [{"id": i} for i in ids]},
    }
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            ok = self.path == "/health" or self.headers["Authorization"] == "Bearer " + key
            body = json.dumps(routes[self.path] if ok else {}).encode()
            self.send_response(200 if ok else 401)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        def log_message(self, *a):
            pass
    server = http.server.HTTPServer(("127.0.0.1", 0), Handler, bind_and_activate=False)
    server.socket.close()
    server.socket = listener
    listener.listen()
    server.serve_forever()
"#;
    let source = format!(
        r#"
import http.server, json, os, sys, time
VERSION = "{VERSION}"
def _bind_socket(config):
    raise RuntimeError("the bootstrap did not replace the bind")
def main():
    assert sys.argv[1:3] == ["serve", "--headless"] and "--no-cache" in sys.argv
    rest = [a for a in sys.argv[3:] if a != "--no-cache"]
    args = dict(zip(rest[::2], rest[1::2]))
    {}
"#,
        body.unwrap_or(server.trim_start())
    );
    let package = dir.join("omlx");
    std::fs::create_dir_all(&package).unwrap();
    std::fs::write(package.join("__init__.py"), "").unwrap();
    std::fs::write(package.join("cli.py"), source).unwrap();
}

#[test]
fn managed_omlx_bootstrap_serves_the_inherited_listener_and_stops() {
    let Some(mut cmd) = python() else { return };
    let dir = tempfile::tempdir().unwrap();
    package(dir.path(), None);
    let base = dir.path().join("base");
    std::fs::create_dir(&base).unwrap();
    std::fs::write(base.join("settings.json"), SETTINGS).unwrap();
    let model = dir.path().join("store").join("Model-4bit");
    std::fs::create_dir_all(&model).unwrap();
    std::fs::write(model.join("config.json"), "{}").unwrap();
    let models = [model];
    let (listener, addr) = listener();
    let key = process::RuntimeKey::fresh().unwrap();
    serve(&mut cmd, addr.port(), &base, &model_dirs(&models, dir.path()).unwrap(), &key);
    cmd.env("PYTHONPATH", dir.path());
    assert!(cmd.get_args().all(|arg| arg != key.as_str()));
    let mut child = launch(cmd, &listener, &key, &models, &AtomicBool::new(false)).unwrap();
    // The server is really up on our port, and wants the key.
    let never = || false;
    assert!(request(addr, "/v1/models", Some(key.as_str()), &never).is_some());
    assert!(request(addr, "/v1/models", None, &never).is_none());
    let pid = child.0.as_ref().unwrap().id();
    assert_eq!(request(addr, "/health", None, &never).unwrap()["pid"], pid);
    assert!(!child.exited());
    child.stop().unwrap();
    drop(listener);
    // Not "the port refuses": a test beside this one may be given it next, or
    // hold a copy of the listener between its own fork and exec.
    assert!(request(addr, "/health", None, &never).is_none_or(|health| health["pid"] != pid));
}

#[test]
fn managed_omlx_server_ends_when_the_app_is_gone() {
    if python().is_none() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let up = dir.path().join("up");
    package(dir.path(), Some("open(os.environ['UP'], 'w').close(); time.sleep(120)"));
    // A shell stands in for the app: it starts the server and dies without a
    // word. The pipe closes when the server, its last holder, has ended.
    let mut app = Command::new("/bin/sh");
    app.arg("-c")
        .arg("OMLX_TRIAL_PARENT=$$ python3 -c \"$BOOT\" serve --headless --no-cache & while ! test -e \"$UP\"; do sleep 0.05; done")
        .env("BOOT", BOOTSTRAP)
        .env("UP", &up)
        .env("PYTHONPATH", dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .process_group(0);
    let mut app = app.spawn().unwrap();
    let mut pipe = app.stdout.take().unwrap();
    assert!(app.wait().unwrap().success());
    let (done, ended) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = pipe.read_to_end(&mut Vec::new());
        let _ = done.send(());
    });
    assert!(ended.recv_timeout(Duration::from_secs(30)).is_ok(), "the server outlived the app");
}
