//! Removing a downloaded speech model or natural voice again. Only catalog
//! ids reach a path. Whatever is loaded or speaking lets go of the file first.

use std::path::Path;
use std::time::Duration;

use app_core::sync::LockExt;

use super::{models, piper, stt, VoiceError, ACTIVE};

/// Remove whisper model `id`; with the last one, the voice detector too.
pub fn model(id: &str) -> Result<(), String> {
    models::whisper_entry(id).ok_or(VoiceError::UnknownModel)?;
    // Held throughout: no listening session starts on a file that is going.
    let active = ACTIVE.lock_ok();
    if active.is_some() {
        return Err(VoiceError::InUse.into());
    }
    stt::release_now();
    model_in(&models::models_dir(), id)
}

fn model_in(dir: &Path, id: &str) -> Result<(), String> {
    let entry = models::whisper_entry(id).ok_or(VoiceError::UnknownModel)?;
    remove_download(dir, entry.file)?;
    let another = models::CATALOG.iter().any(|e| e.kind == models::ModelKind::Whisper && models::installed_in(dir, e));
    if !another {
        remove_download(dir, models::vad_entry().file)?;
    }
    Ok(())
}

/// Remove `lang`'s natural voice; with the last one, Piper itself too.
pub fn natural(lang: &str) -> Result<(), String> {
    piper::voice_for(lang).ok_or(VoiceError::BadArgument)?;
    super::speak_stop();
    piper::kill_current();
    natural_in(&piper::voice_root(), lang)
}

fn natural_in(root: &Path, lang: &str) -> Result<(), String> {
    let voice = piper::voice_for(lang).ok_or(VoiceError::BadArgument)?;
    let voices = piper::voices_dir_in(root);
    remove_download(&voices, &voice.onnx_file())?;
    remove_download(&voices, &voice.json_file())?;
    if !piper::VOICES.iter().any(|v| piper::voice_installed_in(root, v)) {
        let program = piper::program_dir_in(root);
        gone(|| std::fs::remove_dir_all(&program))?;
    }
    Ok(())
}

/// `file` and what an interrupted fetch of it left.
fn remove_download(dir: &Path, file: &str) -> Result<(), String> {
    let _ = std::fs::remove_file(dir.join(format!("{file}.part")));
    gone(|| std::fs::remove_file(dir.join(file)))
}

/// Already gone is fine. Windows keeps a file its stopped reader held for a
/// moment longer.
fn gone(remove: impl Fn() -> std::io::Result<()>) -> Result<(), String> {
    let mut left = 10;
    loop {
        match remove() {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) if left > 0 && cfg!(windows) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => return Err(VoiceError::InUse.into()),
        }
        left -= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A file of the size the catalog expects, without writing the bytes.
    fn sized(path: PathBuf, size: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::File::create(path).unwrap().set_len(size).unwrap();
    }

    #[test]
    fn the_voice_detector_goes_with_the_last_speech_model() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let mut whisper = models::CATALOG.iter().filter(|e| e.kind == models::ModelKind::Whisper);
        let (first, second, vad) = (whisper.next().unwrap(), whisper.next().unwrap(), models::vad_entry());
        for e in [first, second, vad] {
            sized(dir.join(e.file), e.size);
        }
        std::fs::write(dir.join(format!("{}.part", first.file)), b"x").unwrap();
        model_in(dir, first.id).unwrap();
        assert!(!models::installed_in(dir, first) && !dir.join(format!("{}.part", first.file)).exists());
        assert!(models::installed_in(dir, second) && models::installed_in(dir, vad));
        model_in(dir, second.id).unwrap();
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
        model_in(dir, second.id).unwrap();
        for id in [vad.id, "../base", ""] {
            assert_eq!(model_in(dir, id).unwrap_err(), "unknown-model", "{id}");
        }
    }

    #[test]
    fn piper_goes_with_the_last_natural_voice() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for lang in ["de", "en"] {
            let v = piper::voice_for(lang).unwrap();
            sized(piper::voices_dir_in(root).join(v.onnx_file()), v.onnx_size);
            sized(piper::voices_dir_in(root).join(v.json_file()), v.json_size);
        }
        let program = piper::program_dir_in(root);
        sized(program.join("piper"), 1);
        sized(root.join("models").join("base.bin"), 1);
        natural_in(root, "de-DE").unwrap();
        assert!(program.exists());
        natural_in(root, "en").unwrap();
        assert!(!program.exists());
        assert!(root.join("models").join("base.bin").exists());
        assert!(natural_in(root, "../models").is_err());
    }
}
