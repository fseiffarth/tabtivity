use super::*;
use crate::paths::OsKind;

fn spec(id: &str) -> &'static AgentSpec {
    find_spec(id).unwrap_or_else(|| panic!("{id} in registry"))
}

#[test]
fn kiro_has_no_installer_on_a_mac_and_keeps_its_linux_one() {
    let kiro = spec("kiro");
    let refused = require_installer(kiro, OsKind::Macos).unwrap_err();
    assert!(refused.contains(kiro.docs), "{refused}");
    assert!(require_installer(kiro, OsKind::Unix).is_ok());
    assert!(require_installer(spec("claude"), OsKind::Macos).is_ok());
    // Detection is untouched: a copy the user installed is still found.
    assert!(kiro.extra_paths.contains(&".local/bin/kiro-cli"));
}

/// Qoder's installer writes `qodercli` and leaves only a launcher script called
/// `qoder`, outside every launcher dir: looking for that name made a finished
/// install read as failed (mac-installs, 2026-12-25).
#[test]
fn qoder_is_found_where_its_installers_put_it() {
    let qoder = spec("qoder");
    assert_eq!(qoder.bin, "qodercli");
    let home = std::path::PathBuf::from("home");
    for rel in [".local/bin/qodercli", ".qoder/bin/qodercli/qodercli"] {
        let file = home.join(rel);
        let found = spec_path_in_homes(qoder, std::slice::from_ref(&home), &|path| path == file);
        assert_eq!(found, Some(file), "{rel}");
    }
}

#[test]
fn plandex_has_no_installer_anywhere_the_remote_machine_included() {
    for os in [OsKind::Windows, OsKind::Macos, OsKind::Unix] {
        assert!(require_installer(spec("plandex"), os).is_err(), "{os:?}");
    }
    assert!(remote_spec("plandex").is_err());
    assert!(remote_spec("kiro").is_ok());
}

#[test]
fn the_python_agents_install_with_uv_and_upgrade_on_a_rerun() {
    for id in ["swe-agent", "mini-swe-agent"] {
        let cmd = require_installer(spec(id), OsKind::Macos).unwrap();
        assert!(cmd.contains("uv tool install --upgrade"), "{cmd}");
        assert!(cmd.contains("command -v uv") && cmd.contains("UV_UNMANAGED_INSTALL"), "{cmd}");
        assert!(!cmd.contains("pip ") && !cmd.contains('!'), "{cmd}");
    }
    // There is no package of that name to `pip install` on Windows either.
    assert!(require_installer(spec("swe-agent"), OsKind::Windows).is_err());
}

#[cfg(unix)]
#[test]
fn the_uv_lines_are_shell_sh_can_parse() {
    for id in ["swe-agent", "mini-swe-agent"] {
        let ok = std::process::Command::new("/bin/sh")
            .args(["-n", "-c", spec(id).install_cmd])
            .status()
            .unwrap()
            .success();
        assert!(ok, "{id}");
    }
}

#[test]
fn mini_swe_agent_installs_with_uv_on_windows_too() {
    let cmd = require_installer(spec("mini-swe-agent"), OsKind::Windows).unwrap();
    assert!(cmd.contains("tool install --upgrade --python 3.12 mini-swe-agent"), "{cmd}");
    assert!(cmd.contains("UV_UNMANAGED_INSTALL") && !cmd.contains("pip "), "{cmd}");
}

#[test]
fn goose_installs_without_its_questions_on_every_os() {
    let goose = spec("goose");
    assert!(goose.install_cmd.ends_with("| CONFIGURE=false bash"));
    assert!(goose.install_cmd_windows.unwrap().starts_with("$env:CONFIGURE='false';"));
}

#[test]
fn the_installers_with_a_path_switch_get_it() {
    for (id, switch) in [("antigravity", "--skip-path --skip-aliases"), ("qoder", "--skip-path")] {
        let cmd = require_installer(spec(id), OsKind::Windows).unwrap();
        assert!(cmd.ends_with(switch) && cmd.contains("[scriptblock]::Create((irm "), "{cmd}");
    }
}

#[test]
fn no_windows_installer_line_asks_a_question_itself() {
    for agent in AGENTS {
        if let Some(cmd) = agent.install_cmd_windows {
            for asks in ["Read-Host", "-Confirm", "PromptForChoice", "Get-Credential"] {
                assert!(!cmd.contains(asks), "{}: {cmd}", agent.id);
            }
        }
    }
}
