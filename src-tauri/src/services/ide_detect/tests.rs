use super::*;
use tempfile::TempDir;

fn project() -> TempDir {
    TempDir::new().unwrap()
}

fn touch(dir: &Path, rel: &str, body: &str) {
    let path = dir.join(rel);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, body).unwrap();
}

fn ids(found: &[Detected]) -> Vec<IdeId> {
    found.iter().map(|d| d.ide).collect()
}

#[test]
fn nothing_detected_in_a_plain_tree() {
    let p = project();
    touch(p.path(), "src/main.rs", "");
    touch(p.path(), "Cargo.toml", "");
    assert!(detect(p.path()).is_empty());
    assert!(detect(&p.path().join("missing")).is_empty());
}

#[test]
fn idea_products_from_the_iml_module_type() {
    for (module_type, ide) in [
        ("PYTHON_MODULE", IdeId::PyCharm),
        ("CPP_MODULE", IdeId::CLion),
        ("WEB_MODULE", IdeId::WebStorm),
        ("GO_MODULE", IdeId::GoLand),
        ("JAVA_MODULE", IdeId::Idea),
    ] {
        let p = project();
        touch(
            p.path(),
            ".idea/app.iml",
            &format!("<?xml version=\"1.0\"?>\n<module type=\"{module_type}\" version=\"4\">\n</module>"),
        );
        let found = detect(p.path());
        assert_eq!(ids(&found), vec![ide], "{module_type}");
        assert_eq!(found[0].marker, PathBuf::from(".idea"));
        assert_eq!(found[0].target, p.path());
    }
}

#[test]
fn iml_type_outranks_build_file_hints() {
    let p = project();
    touch(p.path(), ".idea/app.iml", "<module type=\"PYTHON_MODULE\" />");
    touch(p.path(), "Cargo.toml", "");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::PyCharm]);
}

#[test]
fn idea_without_an_iml_reads_the_build_files_then_defaults_to_idea() {
    let cases: [(&[&str], IdeId); 11] = [
        (&["CMakeLists.txt"], IdeId::CLion),
        (&["Cargo.toml"], IdeId::RustRover),
        (&["go.mod"], IdeId::GoLand),
        (&["pyproject.toml"], IdeId::PyCharm),
        (&["requirements.txt"], IdeId::PyCharm),
        (&["package.json"], IdeId::WebStorm),
        (&["composer.json", "package.json"], IdeId::PhpStorm),
        (&["Gemfile"], IdeId::RubyMine),
        (&["app/src/main/AndroidManifest.xml", "CMakeLists.txt"], IdeId::AndroidStudio),
        // A Python backend with a web front end is still a PyCharm project.
        (&["package.json", "setup.py"], IdeId::PyCharm),
        (&["pom.xml"], IdeId::Idea),
    ];
    for (files, ide) in cases {
        let p = project();
        fs::create_dir(p.path().join(".idea")).unwrap();
        for f in files {
            let rel: PathBuf = f.split('/').collect();
            touch(p.path(), &rel.to_string_lossy(), "");
        }
        assert_eq!(ids(&detect(p.path())), vec![ide], "{files:?}");
    }
}

#[test]
fn iml_types_for_php_and_ruby() {
    let p = project();
    touch(p.path(), ".idea/app.iml", "<module type=\"WEB_MODULE\" />");
    touch(p.path(), "composer.json", "{}");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::PhpStorm]);

    let p = project();
    touch(p.path(), ".idea/app.iml", "<module type=\"RUBY_MODULE\" />");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::RubyMine]);
}

#[test]
fn an_oversize_iml_is_not_read() {
    let p = project();
    let body = format!("{}<module type=\"PYTHON_MODULE\" />", " ".repeat(70 * 1024));
    touch(p.path(), ".idea/app.iml", &body);
    assert_eq!(ids(&detect(p.path())), vec![IdeId::Idea]);
}

#[test]
fn only_the_first_imls_are_read() {
    let p = project();
    fs::create_dir(p.path().join(".idea")).unwrap();
    for i in 0..MAX_IMLS {
        touch(p.path(), &format!(".idea/a{i:02}.iml"), "<module />");
    }
    touch(p.path(), ".idea/z.iml", "<module type=\"PYTHON_MODULE\" />");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::Idea]);
}

#[cfg(unix)]
#[test]
fn an_iml_that_is_a_device_link_or_a_fifo_is_not_opened() {
    let p = project();
    fs::create_dir(p.path().join(".idea")).unwrap();
    std::os::unix::fs::symlink("/dev/zero", p.path().join(".idea/a.iml")).unwrap();
    super::super::home_io::mkfifo(&p.path().join(".idea/b.iml"));
    let dir = p.path().to_path_buf();
    let found = super::super::home_io::within_deadline(move || ids(&detect(&dir)));
    assert_eq!(found, vec![IdeId::Idea]);
}

#[cfg(unix)]
#[test]
fn an_idea_name_that_is_a_device_link_or_a_fifo_is_not_opened() {
    let p = project();
    fs::create_dir(p.path().join(".idea")).unwrap();
    std::os::unix::fs::symlink("/dev/zero", p.path().join(".idea/.name")).unwrap();
    let dir = p.path().to_path_buf();
    let names = super::super::home_io::within_deadline(move || project_window_names(&dir, &dir));
    assert_eq!(names.len(), 1);
    fs::remove_file(p.path().join(".idea/.name")).unwrap();
    super::super::home_io::mkfifo(&p.path().join(".idea/.name"));
    let dir = p.path().to_path_buf();
    let names = super::super::home_io::within_deadline(move || project_window_names(&dir, &dir));
    assert_eq!(names.len(), 1);
}

#[test]
fn folder_markers_of_the_other_editors() {
    let cases = [
        (".cursor", IdeId::Cursor),
        (".windsurf", IdeId::Windsurf),
        (".zed", IdeId::Zed),
        (".spyproject", IdeId::Spyder),
    ];
    for (marker, ide) in cases {
        let p = project();
        fs::create_dir(p.path().join(marker)).unwrap();
        let found = detect(p.path());
        assert_eq!(ids(&found), vec![ide], "{marker}");
        assert_eq!(found[0].marker, PathBuf::from(marker));
        assert_eq!(found[0].target, p.path());
    }
}

#[test]
fn eclipse_needs_a_companion_file_beside_dot_project() {
    let p = project();
    touch(p.path(), ".project", "<projectDescription/>");
    assert!(detect(p.path()).is_empty(), "a bare .project is too generic");
    touch(p.path(), ".classpath", "");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::Eclipse]);

    let p = project();
    touch(p.path(), ".project", "");
    fs::create_dir(p.path().join(".settings")).unwrap();
    assert_eq!(ids(&detect(p.path())), vec![IdeId::Eclipse]);
}

#[test]
fn sublime_and_rstudio_open_their_one_project_file() {
    let p = project();
    touch(p.path(), "app.sublime-project", "{}");
    touch(p.path(), "analysis.Rproj", "");
    let found = detect(p.path());
    assert_eq!(ids(&found), vec![IdeId::SublimeText, IdeId::RStudio]);
    assert_eq!(found[0].target, p.path().join("app.sublime-project"));
    assert_eq!(found[0].marker, PathBuf::from("app.sublime-project"));
    assert_eq!(found[1].target, p.path().join("analysis.Rproj"));

    touch(p.path(), "other.sublime-project", "{}");
    assert_eq!(detect(p.path())[0].target, p.path(), "two projects → the folder");
}

#[test]
fn xcode_bundles_count_only_on_macos() {
    let p = project();
    fs::create_dir(p.path().join("App.xcodeproj")).unwrap();
    fs::create_dir(p.path().join("App.xcworkspace")).unwrap();
    let found = detect(p.path());
    if cfg!(target_os = "macos") {
        assert_eq!(ids(&found), vec![IdeId::Xcode]);
        assert_eq!(found[0].target, p.path().join("App.xcworkspace"), "the workspace wins");
    } else {
        assert!(found.is_empty());
    }
}

#[test]
fn launch_args_per_ide() {
    let p = project();
    let sublime = |target: &Path| {
        Launcher {
            ide: IdeId::SublimeText,
            exec: "subl".into(),
            display_name: "Sublime Text".into(),
            source: LauncherSource::Path,
        }
        .args_for(target)
    };
    assert_eq!(sublime(&p.path().join("a.sublime-project")), vec!["--project"]);
    assert!(sublime(p.path()).is_empty(), "a folder opens bare");
    let spyder = Launcher {
        ide: IdeId::Spyder,
        exec: "spyder".into(),
        display_name: "Spyder".into(),
        source: LauncherSource::Path,
    };
    assert_eq!(spyder.args_for(p.path()), vec!["-p"]);
    let code = Launcher {
        ide: IdeId::VsCode,
        exec: "code".into(),
        display_name: "Visual Studio Code".into(),
        source: LauncherSource::Path,
    };
    assert!(code.args_for(p.path()).is_empty());
}

#[test]
fn vscode_forks_fall_back_to_vscode_and_ids_round_trip() {
    let code = |name: &str| (name == "code").then(|| PathBuf::from("/usr/bin/code"));
    let got = resolve_launcher(IdeId::Windsurf, &HashMap::new(), &[], &closed_world(&code)).unwrap();
    assert_eq!(got.ide, IdeId::VsCode);
    for ide in IdeId::ALL {
        assert_eq!(IdeId::parse(ide.id()), Some(ide));
    }
}

#[test]
fn a_root_level_iml_counts_too() {
    let p = project();
    fs::create_dir(p.path().join(".idea")).unwrap();
    touch(p.path(), "app.iml", "<module type=\"WEB_MODULE\">");
    assert_eq!(ids(&detect(p.path())), vec![IdeId::WebStorm]);
}

#[test]
fn rider_layout_and_a_solution_both_mean_rider() {
    let p = project();
    fs::create_dir_all(p.path().join(".idea/.idea.App/.idea")).unwrap();
    assert_eq!(ids(&detect(p.path())), vec![IdeId::Rider]);

    let p = project();
    fs::create_dir(p.path().join(".idea")).unwrap();
    touch(p.path(), "App.sln", "");
    let found = detect(p.path());
    assert_eq!(ids(&found), vec![IdeId::Rider, IdeId::VisualStudio]);
    // Both solution IDEs get the one .sln.
    assert_eq!(found[0].target, p.path().join("App.sln"));
    assert_eq!(found[1].target, p.path().join("App.sln"));
    assert_eq!(found[1].marker, PathBuf::from("App.sln"));
}

#[test]
fn visual_studio_from_vs_dir_or_solution_files() {
    let p = project();
    fs::create_dir(p.path().join(".vs")).unwrap();
    let found = detect(p.path());
    assert_eq!(ids(&found), vec![IdeId::VisualStudio]);
    assert_eq!(found[0].marker, PathBuf::from(".vs"));
    assert_eq!(found[0].target, p.path(), "no .sln → the folder");

    touch(p.path(), "One.slnx", "");
    assert_eq!(detect(p.path())[0].target, p.path().join("One.slnx"));

    touch(p.path(), "Two.sln", "");
    assert_eq!(detect(p.path())[0].target, p.path(), "two solutions → the folder");
}

#[test]
fn an_unreal_project_opens_its_game_solution() {
    // UE 5.8's generated layout: two solutions, each as .sln and .slnx.
    let p = project();
    let dir = p.path().join("SkiParkManager5.8");
    fs::create_dir_all(dir.join(".idea")).unwrap();
    for name in [
        "Automation_SkiParkManager.sln",
        "Automation_SkiParkManager.slnx",
        "SkiParkManager.sln",
        "SkiParkManager.slnx",
        "SkiParkManager.uproject",
        "CMakeLists.txt",
    ] {
        touch(&dir, name, "");
    }
    let found = detect(&dir);
    assert_eq!(ids(&found), vec![IdeId::Rider, IdeId::VisualStudio]);
    assert_eq!(found[0].target, dir.join("SkiParkManager.sln"));
    assert_eq!(found[1].target, dir.join("SkiParkManager.sln"));
    assert_eq!(found[1].marker, PathBuf::from("SkiParkManager.sln"));
}

#[test]
fn a_sln_and_slnx_pair_is_one_solution_and_the_folder_name_picks() {
    let p = project();
    let dir = p.path().join("App");
    touch(&dir, "App.slnx", "");
    touch(&dir, "App.sln", "");
    assert_eq!(detect(&dir)[0].target, dir.join("App.sln"), "the .sln of a pair");
    touch(&dir, "Tools.sln", "");
    assert_eq!(detect(&dir)[0].target, dir.join("App.sln"), "named after the folder");
    fs::remove_file(dir.join("App.sln")).unwrap();
    fs::remove_file(dir.join("App.slnx")).unwrap();
    touch(&dir, "Other.sln", "");
    assert_eq!(detect(&dir)[0].target, dir, "nothing singles one out → the folder");
}

#[test]
fn vscode_from_dir_or_workspace_file() {
    let p = project();
    fs::create_dir(p.path().join(".vscode")).unwrap();
    let found = detect(p.path());
    assert_eq!(ids(&found), vec![IdeId::VsCode]);
    assert_eq!(found[0].target, p.path());

    let p = project();
    touch(p.path(), "app.code-workspace", "{}");
    let found = detect(p.path());
    assert_eq!(ids(&found), vec![IdeId::VsCode]);
    assert_eq!(found[0].marker, PathBuf::from("app.code-workspace"));
    assert_eq!(found[0].target, p.path().join("app.code-workspace"));
}

#[test]
fn several_markers_list_in_fixed_order() {
    let p = project();
    fs::create_dir(p.path().join(".vscode")).unwrap();
    fs::create_dir(p.path().join(".idea")).unwrap();
    fs::create_dir(p.path().join(".vs")).unwrap();
    assert_eq!(
        ids(&detect(p.path())),
        vec![IdeId::Idea, IdeId::VisualStudio, IdeId::VsCode]
    );
}

#[test]
fn marker_named_files_are_not_markers() {
    // A *file* called `.idea` is not a JetBrains project.
    let p = project();
    touch(p.path(), ".idea", "");
    touch(p.path(), ".vscode", "");
    assert!(detect(p.path()).is_empty());
}

// ── resolution ────────────────────────────────────────────────────────

fn app(name: &str, exec: &str) -> InstalledApp {
    InstalledApp {
        name: name.to_string(),
        exec: exec.to_string(),
        icon: None,
    }
}

fn closed_world<'a>(on_path: &'a dyn Fn(&str) -> Option<PathBuf>) -> HostProbe<'a> {
    HostProbe {
        on_path,
        toolbox_scripts: None,
        vswhere: &|| None,
    }
}

#[test]
fn installed_matching_per_ide() {
    let installed = vec![
        app("Xcode", "/Applications/Xcode.app"),
        app("PyCharm Professional", "flatpak run --branch=stable com.jetbrains.PyCharm-Professional"),
        app("Visual Studio Code", "/usr/share/code/code"),
        app("IntelliJ IDEA Ultimate", "/opt/idea/bin/idea.sh"),
        app("Rider", "/home/u/.local/share/JetBrains/Toolbox/apps/rider/bin/rider.sh"),
        app("Glider", "/usr/bin/glider"),
        app("Visual Studio 2022", r"C:\VS\Common7\IDE\devenv.exe"),
    ];
    assert_eq!(pick_installed(IdeId::PyCharm, &installed).unwrap().name, "PyCharm Professional");
    assert_eq!(pick_installed(IdeId::VsCode, &installed).unwrap().name, "Visual Studio Code");
    assert_eq!(pick_installed(IdeId::Idea, &installed).unwrap().name, "IntelliJ IDEA Ultimate");
    assert_eq!(pick_installed(IdeId::Rider, &installed).unwrap().name, "Rider");
    assert_eq!(pick_installed(IdeId::VisualStudio, &installed).unwrap().name, "Visual Studio 2022");
    assert!(pick_installed(IdeId::CLion, &installed).is_none());
    assert!(pick_installed(IdeId::GoLand, &installed).is_none());
    assert!(pick_installed(IdeId::Zed, &installed).is_none());

    let installed = vec![
        app("Xcode", "/Applications/Xcode.app/Contents/MacOS/Xcode"),
        app("Zed", "/usr/bin/zeditor"),
        app("Android Studio", "/opt/android-studio/bin/studio.sh"),
        app("Sublime Text", "/opt/sublime_text/sublime_text --class=sublime-text"),
    ];
    assert_eq!(pick_installed(IdeId::Xcode, &installed).unwrap().name, "Xcode");
    assert!(pick_installed(IdeId::VsCode, &installed).is_none());
    assert_eq!(pick_installed(IdeId::AndroidStudio, &installed).unwrap().name, "Android Studio");
    assert_eq!(pick_installed(IdeId::SublimeText, &installed).unwrap().name, "Sublime Text");
}

#[test]
fn vscode_never_matches_xcode_or_codium_by_name_only_when_exec_says_so() {
    let installed = vec![app("Xcode", "/Applications/Xcode.app")];
    assert!(pick_installed(IdeId::VsCode, &installed).is_none());
    let installed = vec![app("VSCodium", "/usr/bin/codium")];
    assert!(pick_installed(IdeId::VsCode, &installed).is_some());
}

#[test]
fn override_wins_over_everything() {
    let on_path = |name: &str| (name == "pycharm").then(|| PathBuf::from("/usr/bin/pycharm"));
    let mut overrides = HashMap::new();
    overrides.insert("pycharm".to_string(), " /opt/mine/pycharm ".to_string());
    let got = resolve_launcher(IdeId::PyCharm, &overrides, &[], &closed_world(&on_path)).unwrap();
    assert_eq!(got.exec, "/opt/mine/pycharm");
    assert_eq!(got.source, LauncherSource::Override);
    assert_eq!(got.ide, IdeId::PyCharm);
}

#[test]
fn blank_override_is_ignored() {
    let on_path = |name: &str| (name == "pycharm").then(|| PathBuf::from("/usr/bin/pycharm"));
    let mut overrides = HashMap::new();
    overrides.insert("pycharm".to_string(), "  ".to_string());
    let got = resolve_launcher(IdeId::PyCharm, &overrides, &[], &closed_world(&on_path)).unwrap();
    assert_eq!(got.source, LauncherSource::Path);
    assert_eq!(got.exec, "/usr/bin/pycharm");
}

#[test]
fn path_outranks_toolbox_outranks_installed() {
    let scripts = TempDir::new().unwrap();
    // What Toolbox writes on each OS.
    let script = if cfg!(windows) { "clion.cmd" } else { "clion" };
    touch(scripts.path(), script, "#!/bin/sh");
    let installed = vec![app("CLion", "/opt/clion/bin/clion.sh")];
    let none = |_: &str| None;
    let probe = HostProbe {
        on_path: &none,
        toolbox_scripts: Some(scripts.path().to_path_buf()),
        vswhere: &|| None,
    };
    let got = resolve_launcher(IdeId::CLion, &HashMap::new(), &installed, &probe).unwrap();
    assert_eq!(got.source, LauncherSource::Toolbox);
    assert_eq!(got.exec, scripts.path().join(script).to_string_lossy());

    let probe = HostProbe {
        on_path: &none,
        toolbox_scripts: None,
        vswhere: &|| None,
    };
    let got = resolve_launcher(IdeId::CLion, &HashMap::new(), &installed, &probe).unwrap();
    assert_eq!(got.source, LauncherSource::Installed);
    assert_eq!(got.display_name, "CLion");
}

#[test]
fn windows_never_picks_the_bare_sh_script_beside_a_cmd() {
    let dir = Path::new("scripts");
    // Toolbox's Windows scripts dir: `Rider` (sh, for Git Bash) and `Rider.cmd`.
    let toolbox = |p: &Path| p == dir.join("rider") || p == dir.join("rider.cmd");
    assert_eq!(script_in_for(true, dir, "rider", &toolbox), Some(dir.join("rider.cmd")));
    assert_eq!(script_in_for(false, dir, "rider", &toolbox), Some(dir.join("rider")));
    let bare_only = |p: &Path| p == dir.join("rider");
    assert_eq!(script_in_for(true, dir, "rider", &bare_only), None);
    let exe = |p: &Path| p == dir.join("devenv.exe");
    assert_eq!(script_in_for(true, dir, "devenv", &exe), Some(dir.join("devenv.exe")));
}

#[test]
fn jetbrains_products_fall_back_to_idea() {
    let on_path = |name: &str| (name == "idea").then(|| PathBuf::from("/usr/bin/idea"));
    let got = resolve_launcher(IdeId::PyCharm, &HashMap::new(), &[], &closed_world(&on_path)).unwrap();
    assert_eq!(got.ide, IdeId::Idea);
    assert_eq!(got.display_name, "IntelliJ IDEA");
    assert!(resolve_launcher(IdeId::VsCode, &HashMap::new(), &[], &closed_world(&on_path)).is_none());
}

#[test]
fn visual_studio_falls_back_to_rider_then_vscode_and_targets_follow() {
    let p = project();
    touch(p.path(), "App.sln", "");
    let detected = detect(p.path()).remove(0);
    assert_eq!(detected.ide, IdeId::VisualStudio);

    let rider = |name: &str| (name == "rider").then(|| PathBuf::from("/usr/bin/rider"));
    let got = resolve_launcher(IdeId::VisualStudio, &HashMap::new(), &[], &closed_world(&rider)).unwrap();
    assert_eq!(got.ide, IdeId::Rider);
    assert_eq!(got.target_for(&detected, p.path()), p.path().join("App.sln"));

    let code = |name: &str| (name == "code").then(|| PathBuf::from("/usr/bin/code"));
    let got = resolve_launcher(IdeId::VisualStudio, &HashMap::new(), &[], &closed_world(&code)).unwrap();
    assert_eq!(got.ide, IdeId::VsCode);
    assert_eq!(got.target_for(&detected, p.path()), p.path(), "VS Code gets the folder, not the .sln");

    let none = |_: &str| None;
    assert!(resolve_launcher(IdeId::VisualStudio, &HashMap::new(), &[], &closed_world(&none)).is_none());
}

#[test]
fn vswhere_is_the_last_resort_for_visual_studio() {
    let none = |_: &str| None;
    let probe = HostProbe {
        on_path: &none,
        toolbox_scripts: None,
        vswhere: &|| Some(PathBuf::from(r"C:\VS\devenv.exe")),
    };
    let got = resolve_launcher(IdeId::VisualStudio, &HashMap::new(), &[], &probe).unwrap();
    assert_eq!(got.source, LauncherSource::Vswhere);
    assert_eq!(got.ide, IdeId::VisualStudio);
}

#[test]
fn ids_round_trip_and_serialize_as_snake_case() {
    for ide in IdeId::ALL {
        assert_eq!(IdeId::parse(ide.id()), Some(ide));
        assert_eq!(serde_json::to_value(ide).unwrap(), ide.id());
    }
    assert_eq!(IdeId::parse("emacs"), None);
}

fn names(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

#[test]
fn an_open_ide_window_is_found_by_class_and_project_title() {
    let proj = names(&["my-app"]);
    for (ide, class, title) in [
        (IdeId::PyCharm, "jetbrains-pycharm\0jetbrains-pycharm\0", "my-app – main.py"),
        (IdeId::PyCharm, "jetbrains-pycharm-ce\0jetbrains-pycharm-ce\0", "my-app [~/src/my-app] – main.py"),
        (IdeId::PyCharm, "pycharm64.exe", "my-app – main.py"),
        (IdeId::VsCode, "code\0Code\0", "● main.py - my-app - Visual Studio Code"),
        (IdeId::VsCode, "code\0Code\0", "my-app - Visual Studio Code"),
        (IdeId::VsCode, "Code.exe", "my-app (Workspace) - Visual Studio Code"),
        (IdeId::VsCode, "vscodium\0VSCodium\0", "main.py — my-app — VSCodium"),
        // macOS: the owning app's name (2442o).
        (IdeId::VsCode, "Code", "main.py — my-app"),
        (IdeId::Idea, "IntelliJ IDEA", "my-app – Main.java"),
        (IdeId::PyCharm, "PyCharm", "my-app – main.py"),
        (IdeId::AndroidStudio, "Android Studio", "my-app – MainActivity.kt"),
    ] {
        assert!(window_shows_project(ide, class, title, &proj), "{class:?} {title:?}");
    }
}

#[test]
fn other_projects_and_other_apps_are_not_raised() {
    let proj = names(&["app"]);
    for (ide, class, title) in [
        // Another project, its name merely containing this one's.
        (IdeId::PyCharm, "jetbrains-pycharm\0jetbrains-pycharm\0", "my-app – main.py"),
        (IdeId::VsCode, "code\0Code\0", "main.py - webapp - Visual Studio Code"),
        // The right title in another program.
        (IdeId::PyCharm, "jetbrains-idea\0jetbrains-idea\0", "app – main.py"),
        (IdeId::VsCode, "xcode", "app - Xcode"),
        (IdeId::VsCode, "firefox\0firefox\0", "app - Visual Studio Code - Mozilla Firefox"),
    ] {
        assert!(!window_shows_project(ide, class, title, &proj), "{class:?} {title:?}");
    }
    assert!(!window_shows_project(IdeId::VsCode, "code\0Code\0", "", &[]));
}

#[test]
fn window_names_add_the_jetbrains_name_and_the_workspace_stem() {
    let p = project();
    let dir = p.path().join("proj");
    touch(&dir, ".idea/.name", "Pretty Name\n");
    touch(&dir, "team.code-workspace", "{}");
    assert_eq!(
        project_window_names(&dir, &dir.join("team.code-workspace")),
        names(&["proj", "Pretty Name", "team"])
    );
    assert_eq!(project_window_names(&dir, &dir), names(&["proj", "Pretty Name"]));
    assert_eq!(
        project_window_names(&dir, &dir.join("Game.sln")),
        names(&["proj", "Pretty Name", "Game"]),
        "Rider titles the window after the solution"
    );
}
