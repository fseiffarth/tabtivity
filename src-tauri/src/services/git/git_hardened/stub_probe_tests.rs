use super::*;

/// 2442t: the macOS git stub without the Command Line Tools is not run
/// (it would raise the system dialog); any other git, or the stub with the
/// tools installed, is.
#[test]
fn the_mac_git_stub_counts_as_missing_without_the_tools() {
    use mac_stub::stub_without_tools;
    let tools = tempfile::tempdir().unwrap();
    let dir = || Some(tools.path().to_path_buf());
    let stub = Path::new("/usr/bin/git");
    assert!(stub_without_tools(Some(stub), || None));
    assert!(stub_without_tools(Some(stub), dir), "the folder is there before its git is");
    let bin = tools.path().join("usr").join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("git"), "").unwrap();
    assert!(!stub_without_tools(Some(stub), dir));
    assert!(!stub_without_tools(Some(Path::new("/opt/homebrew/bin/git")), || None));
    assert!(!stub_without_tools(None, || None));
}

/// A failed read is "no repo" only on git's own not-a-repo answer; a host
/// without git, a refused repo and a silent failure are errors.
#[test]
fn a_failed_read_is_no_repo_only_on_gits_own_answer() {
    assert_eq!(
        read_failure(Some(128), b"fatal: not a git repository (or any of the parent directories): .git\n"),
        ReadFailure::NotARepo
    );
    assert_eq!(
        read_failure(Some(SHELL_NOT_FOUND), b"sh: 1: git: not found\n"),
        ReadFailure::Error(HOST_GIT_MISSING.to_string())
    );
    let owner = b"fatal: detected dubious ownership in repository at '/srv/x'\n";
    assert_eq!(
        read_failure(Some(128), owner),
        ReadFailure::Error("fatal: detected dubious ownership in repository at '/srv/x'".into())
    );
    assert_eq!(read_failure(Some(1), b""), ReadFailure::Error("git exited with status 1".into()));
    assert_eq!(read_failure(None, b""), ReadFailure::Error("git was stopped by a signal".into()));
}
