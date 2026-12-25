//! A UTF-8 `LANG` for local terminals on macOS. An app started from Finder (or
//! by launchd) has no locale variable, unlike one started from Terminal.app,
//! which sets `LANG` itself: zsh, `ls` and tmux then run in the C locale and
//! print `?` or `_` for everything outside ASCII.

use std::path::Path;

use crate::terminal::PtyOptions;

const FALLBACK: &str = "en_US.UTF-8";

/// Give a **local** launch a `LANG` when its environment names no locale. In
/// `opts.env`, not on the PTY's child alone: a tmux session takes its
/// environment from there (`tmux_local::local_tmux_args`). An `ssh` or
/// container client is left alone: it would hand this machine's locale to one
/// that may not have it. Only macOS starts apps without a locale.
pub fn apply(opts: &mut PtyOptions) {
    if !cfg!(target_os = "macos") || opts.cmd == "ssh" || crate::services::sandbox::is_engine_cmd(&opts.cmd) {
        return;
    }
    let child = |name: &str| opts.env.get(name).cloned().or_else(|| std::env::var(name).ok());
    if !names_a_locale(child) {
        opts.env.insert("LANG".to_string(), user_lang().to_string());
    }
}

/// Whether the environment `var` reads sets the character type's locale; an
/// empty variable counts as unset, as `setlocale` has it.
fn names_a_locale(var: impl Fn(&str) -> Option<String>) -> bool {
    ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|name| var(name).is_some_and(|value| !value.is_empty()))
}

/// The user's own locale in UTF-8 where this machine has it, else [`FALLBACK`].
/// One small file read, once per run; no `defaults` or `locale` process.
fn user_lang() -> &'static str {
    static LANG: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    LANG.get_or_init(|| {
        lang_for(apple_locale().as_deref(), |name| Path::new("/usr/share/locale").join(name).is_dir())
    })
}

/// `AppleLocale` from the user's global preferences.
fn apple_locale() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        let file = crate::paths::home_dir().join("Library").join("Preferences").join(".GlobalPreferences.plist");
        let prefs = plist::Value::from_file(file).ok()?.into_dictionary()?;
        prefs.get("AppleLocale").and_then(plist::Value::as_string).map(str::to_string)
    }
    #[cfg(not(target_os = "macos"))]
    None
}

/// The POSIX locale of an `AppleLocale` (`de_DE`, `en_DE@rg=dezzzz`,
/// `zh-Hans_CN`) when it `exists`, else [`FALLBACK`]: `en_DE`, English in
/// Germany, is none macOS ships.
fn lang_for(apple: Option<&str>, exists: impl Fn(&str) -> bool) -> String {
    let posix = |apple: &str| {
        let (language, region) = apple.split('@').next()?.rsplit_once('_')?;
        let language = language.split(['-', '_']).next()?;
        let plain = |part: &str| (2..=3).contains(&part.len()) && part.chars().all(|c| c.is_ascii_alphanumeric());
        (plain(language) && plain(region)).then(|| format!("{language}_{region}.UTF-8"))
    };
    apple.and_then(posix).filter(|name| exists(name)).unwrap_or_else(|| FALLBACK.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_locale_the_environment_names_is_kept() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| pairs.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
        };
        for name in ["LC_ALL", "LC_CTYPE", "LANG"] {
            assert!(names_a_locale(|asked| (asked == name).then(|| "C".to_string())), "{name}");
        }
        assert!(!names_a_locale(env(&[])));
        assert!(!names_a_locale(env(&[("LANG", ""), ("LC_ALL", "")])), "empty is unset");
        assert!(names_a_locale(env(&[("LC_ALL", ""), ("LANG", "de_DE.UTF-8")])));
        // Says nothing about which characters print.
        assert!(!names_a_locale(env(&[("LC_TIME", "de_DE.UTF-8"), ("LANGUAGE", "de")])));
    }

    #[test]
    fn the_users_locale_is_taken_where_the_machine_has_it() {
        let shipped = |name: &str| ["de_DE.UTF-8", "zh_CN.UTF-8", "en_US.UTF-8"].contains(&name);
        assert_eq!(lang_for(Some("de_DE"), shipped), "de_DE.UTF-8");
        assert_eq!(lang_for(Some("de_DE@rg=atzzzz"), shipped), "de_DE.UTF-8");
        assert_eq!(lang_for(Some("zh-Hans_CN"), shipped), "zh_CN.UTF-8");
        assert_eq!(lang_for(Some("zh_Hans_CN"), shipped), "zh_CN.UTF-8");
        for unusable in [None, Some("en_DE"), Some("de"), Some(""), Some("_"), Some("../x_DE"), Some("de_DE/..")] {
            assert_eq!(lang_for(unusable, shipped), FALLBACK, "{unusable:?}");
        }
        // A name that is no locale never reaches the folder check.
        assert_eq!(lang_for(Some("../x_DE"), |_| true), FALLBACK);
        assert_eq!(lang_for(Some("de_DE/.."), |_| true), FALLBACK);
    }

    #[test]
    fn only_a_macos_launch_on_this_machine_gets_a_lang() {
        let launch = |cmd: &str, lang: Option<&str>| {
            let mut opts: PtyOptions = serde_json::from_value(serde_json::json!({
                "id": "t", "cmd": cmd, "args": [], "cwd": "", "cols": 80, "rows": 24,
            }))
            .expect("options");
            // Every locale variable set by the tab, so the test's own environment is not asked.
            for name in ["LC_ALL", "LC_CTYPE", "LANG"] {
                opts.env.insert(name.into(), String::new());
            }
            if let Some(lang) = lang {
                opts.env.insert("LANG".into(), lang.into());
            }
            apply(&mut opts);
            opts.env["LANG"].clone()
        };
        for cmd in ["", "claude", "/usr/bin/sandbox-exec"] {
            assert_eq!(launch(cmd, None).ends_with(".UTF-8"), cfg!(target_os = "macos"), "{cmd}");
        }
        assert_eq!(launch("ssh", None), "");
        assert_eq!(launch("docker", None), "");
        assert_eq!(launch("", Some("C")), "C");
    }
}
