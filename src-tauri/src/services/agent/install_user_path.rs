//! Windows: the installers add their launcher dirs, all inside the app's
//! install home, to the user's own `Path` (`HKCU\Environment`). The user's
//! terminals would then run the app's copies, and the install tree is never on
//! the host's PATH, so those entries are removed again: after every installer
//! run ([`guard`]) and at launch ([`clean_at_launch`], for terminal-tab runs,
//! CLI self-updates and earlier installs). The vendors' own switches come
//! first (`agent_install::WINDOWS_SWITCHES`); this is for the rest.
//!
//! Removing is not enough. A .NET installer reads the value *expanded*, with
//! its own environment, and writes the whole text back: under the installer's
//! `USERPROFILE` the user's `%USERPROFILE%\…` entries (Windows' default
//! `WindowsApps` one among them) become folders inside the install home. Those
//! are put back in the user's spelling, never dropped.
//!
//! The decision ([`cleaned`]) is pure over strings and tested on every OS; only
//! the registry reading and writing is Windows'.

#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::HashMap;
use std::path::Path;

/// A `Path` value: its stored text, unexpanded, and whether it is
/// `REG_EXPAND_SZ` (else `REG_SZ`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PathValue {
    pub text: String,
    pub expand: bool,
}

/// What [`cleaned`] asks about the machine.
pub(crate) struct Machine<'a> {
    /// The app's install homes.
    pub roots: &'a [String],
    /// The user's own profile folder.
    pub home: &'a str,
    /// The user's own environment.
    pub env: &'a dyn Fn(&str) -> Option<String>,
    pub exists: &'a dyn Fn(&str) -> bool,
}

/// Where Windows' own default user `Path` entry points, under the profile.
const WINDOWS_APPS: &str = r"AppData\Local\Microsoft\WindowsApps";

/// `%NAME%` references replaced through `env`; an unknown name stays.
fn expand(text: &str, env: &dyn Fn(&str) -> Option<String>) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find('%') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        match after.find('%').and_then(|end| Some((end, env(&after[..end])?))) {
            Some((end, value)) => {
                out.push_str(&value);
                rest = &after[end + 1..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The folder an entry names, as path components in their own case.
fn components(entry: &str, env: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    let expanded = expand(entry.trim().trim_matches('"'), env).replace('/', r"\");
    let plain = expanded.strip_prefix(r"\\?\").unwrap_or(&expanded);
    plain.split('\\').filter(|part| !part.is_empty()).map(str::to_string).collect()
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// `path`'s components past `root`'s, when it is `root` or inside it: whole
/// components, so a sibling that only starts with the same name is not.
fn below<'a>(path: &'a [String], root: &[String]) -> Option<&'a [String]> {
    (!root.is_empty() && path.len() >= root.len() && path.iter().zip(root).all(|(a, b)| same(a, b)))
        .then(|| &path[root.len()..])
}

fn equal(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
}

/// The environment an installer of `root` ran with: the user's, under the
/// install run's own profile variables.
fn installer_env<'a>(root: &str, env: &'a dyn Fn(&str) -> Option<String>) -> impl Fn(&str) -> Option<String> + 'a {
    let own: HashMap<String, String> = crate::services::agent_install::install_env_under(true, Path::new(root))
        .into_iter()
        .map(|(k, v)| (k.to_uppercase(), v))
        .collect();
    move |name| own.get(&name.to_uppercase()).cloned().or_else(|| env(name))
}

/// What the user's `Path` should read instead of `current`, or `None` when
/// nothing in it is inside an install home (then nothing is written).
/// `before` is the value read ahead of the installer run, where there was one.
///
/// An entry inside an install home is, in this order: one of `before`'s own,
/// which the installer expanded under its profile (put back as the user wrote
/// it); else one an earlier run did that to (Windows' `WindowsApps` entry, or a
/// folder the install home does not have and the profile does: rewritten to
/// `%USERPROFILE%\…`); else ours, and removed. Everything else stays, in the
/// user's spelling from `before` where it names the same folder.
pub(crate) fn cleaned(before: Option<&PathValue>, current: &PathValue, m: &Machine) -> Option<PathValue> {
    let roots: Vec<Vec<String>> = m.roots.iter().map(|r| components(r, m.env)).collect();
    let installers: Vec<_> = m.roots.iter().map(|r| installer_env(r, m.env)).collect();
    let inside = |path: &[String]| roots.iter().position(|root| below(path, root).is_some());

    // The user's own entries from before the run, each usable once.
    let mut users: Vec<Option<&str>> = before
        .map(|b| b.text.split(';').filter(|e| !e.trim().is_empty() && inside(&components(e, m.env)).is_none()).map(Some).collect())
        .unwrap_or_default();
    let theirs: Vec<&str> = users.iter().flatten().copied().collect();
    let mut take = |path: &[String], env: &dyn Fn(&str) -> Option<String>| {
        let at = users.iter().position(|u| u.is_some_and(|u| equal(&components(u, env), path)))?;
        users[at].take()
    };

    let mut found = false;
    let mut rewrote = false;
    let mut kept: Vec<String> = Vec::new();
    for entry in current.text.split(';') {
        if entry.trim().is_empty() {
            kept.push(entry.to_string());
            continue;
        }
        let path = components(entry, m.env);
        let Some(index) = inside(&path) else {
            kept.push(take(&path, m.env).unwrap_or(entry).to_string());
            continue;
        };
        found = true;
        if let Some(user) = take(&path, &installers[index]) {
            kept.push(user.to_string());
            continue;
        }
        let suffix = below(&path, &roots[index]).unwrap_or_default().join(r"\");
        let at_root = format!(r"{}\{suffix}", m.roots[index]);
        let at_home = format!(r"{}\{suffix}", m.home);
        if !suffix.is_empty() && (same(&suffix, WINDOWS_APPS) || (!(m.exists)(&at_root) && (m.exists)(&at_home))) {
            kept.push(format!(r"%USERPROFILE%\{suffix}"));
            rewrote = true;
        }
    }
    if !found {
        return None;
    }
    // Nothing else differs: the value as it was, empty segments and type too.
    let names: Vec<&str> = kept.iter().map(String::as_str).filter(|e| !e.trim().is_empty()).collect();
    if let Some(before) = before.filter(|_| names == theirs) {
        let text = before
            .text
            .split(';')
            .filter(|e| e.trim().is_empty() || inside(&components(e, m.env)).is_none())
            .collect::<Vec<_>>()
            .join(";");
        return Some(PathValue { text, expand: before.expand });
    }
    let text = kept.join(";");
    let expand = current.expand || (text.contains('%') && (rewrote || before.is_some_and(|b| b.expand)));
    Some(PathValue { text, expand })
}

/// Held across an installer run: cleans the user's `Path` when dropped, however
/// the run ended. Does nothing off Windows.
#[must_use]
pub struct RunGuard {
    before: Option<PathValue>,
}

pub fn guard() -> RunGuard {
    RunGuard { before: registry::read().ok().flatten() }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        clean(self.before.as_ref());
    }
}

/// [`clean`] with no run to compare with, off the launching thread.
pub fn clean_at_launch() {
    if cfg!(windows) {
        std::thread::spawn(|| clean(None));
    }
}

/// The install homes under the current and, where the name changed, the old
/// state dir.
fn roots() -> (Vec<String>, Option<String>) {
    use crate::brand::Name;
    let base = crate::storage::state_dir_base();
    let under = |name: String| crate::services::agent_install::install_root_in(&base.join(name));
    let old = crate::brand::PAIR.legacy(Name::STATE_DIR_NAME).map(under);
    let mut all = vec![crate::services::agent_install::install_root(), under(crate::brand::PAIR.cur(Name::STATE_DIR_NAME))];
    all.extend(old.clone());
    let text = |p: &std::path::PathBuf| p.to_string_lossy().into_owned();
    let mut all: Vec<String> = all.iter().filter(|p| p.is_absolute()).map(text).collect();
    all.dedup();
    (all, old.as_ref().map(text))
}

/// Read, decide, write. A value that cannot be read, or is no string, is left
/// alone.
fn clean(before: Option<&PathValue>) {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let Ok(Some(current)) = registry::read() else {
        return;
    };
    let (roots, old) = roots();
    let home = crate::paths::home_dir().to_string_lossy().into_owned();
    let env = |name: &str| std::env::var(name).ok();
    let exists = |path: &str| Path::new(path).is_dir();
    let machine = Machine { roots: &roots, home: &home, env: &env, exists: &exists };
    let Some(next) = cleaned(before, &current, &machine) else {
        return;
    };
    if let Some(old) = old {
        if current.text.to_lowercase().contains(&old.to_lowercase()) {
            crate::brand::legacy_hit("state-dir");
        }
    }
    // A value the run created goes away whole; the user's own stays, empty.
    let delete = next.text.is_empty() && before.is_none();
    if let Err(error) = registry::write((!delete).then_some(&next)) {
        eprintln!("user PATH: could not remove the installer's entries: {error}");
    }
}

/// No registry off Windows, and none in a test: a test never touches the
/// developer's own `Path`.
#[cfg(any(not(windows), test))]
mod registry {
    use super::PathValue;

    pub(super) fn read() -> Result<Option<PathValue>, ()> {
        Err(())
    }

    pub(super) fn write(_value: Option<&PathValue>) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(all(windows, not(test)))]
mod registry {
    use super::PathValue;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, LPARAM, WPARAM};
    use windows::Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SAM_FLAGS, REG_SZ, REG_VALUE_TYPE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };

    const VALUE: PCWSTR = w!("Path");

    struct Key(HKEY);

    impl Drop for Key {
        fn drop(&mut self) {
            // SAFETY: the handle `open` returned, closed once.
            let _ = unsafe { RegCloseKey(self.0) };
        }
    }

    fn open(access: REG_SAM_FLAGS) -> Result<Key, ()> {
        let mut key = HKEY::default();
        // SAFETY: a static subkey name and an out-pointer to a local.
        let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, w!("Environment"), None, access, &mut key) };
        (status == ERROR_SUCCESS).then(|| Key(key)).ok_or(())
    }

    /// The stored text, unexpanded; `None` when there is no value.
    pub(super) fn read() -> Result<Option<PathValue>, ()> {
        let key = open(KEY_QUERY_VALUE)?;
        let mut kind = REG_VALUE_TYPE::default();
        let mut bytes = 0u32;
        // SAFETY: a size query, writing only the two locals.
        let status = unsafe { RegQueryValueExW(key.0, VALUE, None, Some(&mut kind), None, Some(&mut bytes)) };
        if status == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if status != ERROR_SUCCESS || (kind != REG_SZ && kind != REG_EXPAND_SZ) {
            return Err(());
        }
        let mut units = vec![0u16; (bytes as usize).div_ceil(2)];
        // SAFETY: `units` holds at least `bytes` bytes; a value that grew since
        // the size query answers ERROR_MORE_DATA.
        let status = unsafe {
            RegQueryValueExW(key.0, VALUE, None, Some(&mut kind), Some(units.as_mut_ptr().cast()), Some(&mut bytes))
        };
        if status != ERROR_SUCCESS || (kind != REG_SZ && kind != REG_EXPAND_SZ) {
            return Err(());
        }
        units.truncate(bytes as usize / 2);
        while units.last() == Some(&0) {
            units.pop();
        }
        let text = String::from_utf16(&units).map_err(|_| ())?;
        Ok(Some(PathValue { text, expand: kind == REG_EXPAND_SZ }))
    }

    /// Store `value` (`None` deletes it) and tell running programs, as the
    /// installers do.
    pub(super) fn write(value: Option<&PathValue>) -> Result<(), String> {
        let key = open(KEY_SET_VALUE).map_err(|()| "cannot open HKCU\\Environment".to_string())?;
        let status = match value {
            Some(value) => {
                let data: Vec<u8> =
                    value.text.encode_utf16().chain(std::iter::once(0)).flat_map(u16::to_le_bytes).collect();
                let kind = if value.expand { REG_EXPAND_SZ } else { REG_SZ };
                // SAFETY: an open key and a slice the call only reads.
                unsafe { RegSetValueExW(key.0, VALUE, None, kind, Some(&data)) }
            }
            // SAFETY: an open key and a static name.
            None => unsafe { RegDeleteValueW(key.0, VALUE) },
        };
        if status != ERROR_SUCCESS {
            return Err(format!("registry error {}", status.0));
        }
        let what = w!("Environment");
        // SAFETY: the string is static, so it outlives the broadcast.
        unsafe {
            SendMessageTimeoutW(
                HWND_BROADCAST,
                WM_SETTINGCHANGE,
                WPARAM(0),
                LPARAM(what.as_ptr() as isize),
                SMTO_ABORTIFHUNG,
                5000,
                None,
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
