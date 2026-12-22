use super::*;

const ROOT: &str = r"C:\Users\ann\AppData\Roaming\app\agents\install";
const HOME: &str = r"C:\Users\ann";
const DEFAULT: &str = r"%USERPROFILE%\AppData\Local\Microsoft\WindowsApps";

fn env(name: &str) -> Option<String> {
    Some(match name.to_uppercase().as_str() {
        "USERPROFILE" => HOME.to_string(),
        "APPDATA" => format!(r"{HOME}\AppData\Roaming"),
        "LOCALAPPDATA" => format!(r"{HOME}\AppData\Local"),
        _ => return None,
    })
}

fn run(before: Option<&PathValue>, current: &PathValue, dirs: &[String]) -> Option<PathValue> {
    let roots = [ROOT.to_string()];
    // Folders are compared whatever separator the caller used.
    let exists = |path: &str| dirs.iter().any(|d| same(&d.replace('/', r"\"), &path.replace('/', r"\")));
    cleaned(before, current, &Machine { roots: &roots, home: HOME, env: &env, exists: &exists })
}

fn sz(text: impl Into<String>) -> PathValue {
    PathValue { text: text.into(), expand: false }
}

fn expanding(text: impl Into<String>) -> PathValue {
    PathValue { text: text.into(), expand: true }
}

fn ours(rel: &str) -> String {
    format!(r"{ROOT}\{rel}")
}

#[test]
fn only_entries_inside_the_install_home_go_and_a_name_prefix_is_not_inside() {
    let siblings = format!(r"{ROOT}-old\bin;{ROOT}er;C:\tools");
    let current = sz(format!(r"{};{siblings};{}", ours(r".grok\bin"), ours(r".local\bin")));
    assert_eq!(run(None, &current, &[]), Some(sz(siblings.clone())));
    // Nothing of ours: nothing is written.
    assert_eq!(run(None, &sz(siblings), &[]), None);
    assert_eq!(run(Some(&sz("C:\\x")), &expanding(DEFAULT), &[]), None);
}

#[test]
fn an_entry_is_ours_however_it_is_spelled() {
    let spellings = [
        format!("\"{}\"", ours(r"npm")),
        ours(r"npm").to_uppercase(),
        ours(r"npm").replace('\\', "/") + "/",
        format!(r"\\?\{}", ours("npm")),
        r"%APPDATA%\app\agents\install\.local\bin".to_string(),
        ROOT.to_string(),
    ];
    for spelling in spellings {
        let current = expanding(format!(r"{spelling};C:\tools"));
        assert_eq!(run(None, &current, &[]), Some(expanding(r"C:\tools")), "{spelling}");
    }
}

/// A .NET installer reads the value expanded under its own profile and writes
/// all of it back, as `REG_SZ`, with its dir in front.
#[test]
fn a_rewritten_value_gets_the_users_spelling_and_type_back() {
    let before = expanding(format!(r"{DEFAULT};%APPDATA%\npm;C:\tools;"));
    let rewritten = [
        ours(r".grok\bin"),
        ours(r"AppData\Local\Microsoft\WindowsApps"),
        ours(r"AppData\Roaming\npm"),
        r"C:\tools".to_string(),
    ]
    .join(";");
    assert_eq!(run(Some(&before), &sz(rewritten.clone()), &[]), Some(before.clone()));

    // Something else changed meanwhile: only ours goes, the rest stays.
    let changed = sz(format!(r"{rewritten};D:\new"));
    let expected = expanding(format!(r"{DEFAULT};%APPDATA%\npm;C:\tools;D:\new"));
    assert_eq!(run(Some(&before), &changed, &[]), Some(expected));
}

#[test]
fn a_reordered_value_without_our_entry_is_the_one_from_before() {
    let before = sz(r"C:\a;;C:\b");
    let current = sz(format!(r"{};C:\a;C:\b", ours(r"AppData\Local\cursor-agent")));
    assert_eq!(run(Some(&before), &current, &[]), Some(before.clone()));
    // An appended entry, and a value that had only that.
    assert_eq!(run(Some(&sz("")), &sz(ours("npm")), &[]), Some(sz("")));
    assert_eq!(run(None, &sz(ours("npm")), &[]), Some(sz("")));
}

/// What an earlier run left, with no value from before it.
#[test]
fn leftovers_are_removed_and_the_users_expanded_entries_restored() {
    let current = sz([
        ours(r".local\bin"),
        ours(r"AppData\Local\Microsoft\WindowsApps"),
        ours("go\\bin"),
        ours("gone"),
    ]
    .join(";"));
    let dirs = [ours(r".local\bin"), format!(r"{HOME}\.local\bin"), format!(r"{HOME}\go\bin")];
    assert_eq!(
        run(None, &current, &dirs),
        Some(expanding(format!(r"{DEFAULT};%USERPROFILE%\go\bin")))
    );
}

#[test]
fn a_leftover_already_there_before_the_run_is_removed_too() {
    let before = expanding(format!(r"{};C:\tools", ours(".grok\\bin")));
    let current = expanding(format!(r"{};C:\tools;{}", ours(".grok\\bin"), ours("npm")));
    assert_eq!(run(Some(&before), &current, &[]), Some(expanding(r"C:\tools")));
}
