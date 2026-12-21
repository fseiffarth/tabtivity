//! One listening session: frames from an [`AudioSource`] through the voice
//! detector to a [`Transcriber`] on its own worker thread, and the events the
//! owner's window sees. Generic over both, so the owner, pause, gate and
//! stop rules are tested with fakes, without a sound card or a model.
//!
//! Threads: the capture callback (cpal's) only resamples and sends; this
//! session thread segments and emits; the worker holds whisper, one job at a
//! time, finals in order. A final that is due aborts a partial in flight
//! (whisper's abort callback), so the partial never delays it.
//!
//! Partials (`voice:partial`) are the renderer's provisional text, written
//! straight into the input field, so each one is the transcript of the WHOLE
//! open segment so far, never a tail. While the segment is short that is one
//! run over all of it. A long one would cost more with every partial, so the
//! text before a seam (a [`vad::SEAM_SILENCE_MS`] pause the detector heard
//! inside the segment) is committed once and kept: later partials run only
//! on the audio after the seam and emit `committed + tail`. Cadence is
//! adaptive ([`Pacing`]): the first partial as soon as there is speech, the
//! next one a small gap after the previous finished. The final is always one
//! run over the whole segment (a seam is not a sentence end; a final split
//! there would punctuate mid-sentence), and replaces whatever the partials said.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use app_core::CoreCtx;
use serde::{Deserialize, Serialize};

use super::gpu::VoiceDevice;
use super::vad::{Vad, VadConfig, VadEvent, RATE};
use super::{phantom, ListenRequest, Owner, VoiceError, EV_ERROR, EV_FINAL, EV_LANG, EV_LEVEL, EV_PARTIAL, EV_STATE, EV_VAD};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ListenMode {
    /// Words into the draft; 700 ms of silence ends a segment.
    Dictate,
    /// The pause after speech sends (step 4); the pause is the setting.
    HandsFree,
}

/// The switches a session's threads share with the commands.
#[derive(Default)]
pub struct Control {
    stop: AtomicBool,
    abort: AtomicBool,
    paused: AtomicBool,
}

impl Control {
    /// Stop listening; the open segment and the queued ones are still
    /// transcribed and sent.
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    /// Stop now: nothing more is transcribed or sent.
    pub fn abort(&self) {
        self.abort.store(true, Ordering::SeqCst);
        self.stop();
    }

    pub fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    pub fn aborted(&self) -> bool {
        self.abort.load(Ordering::SeqCst)
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    pub fn paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }
}

/// Half-duplex with the OS voice: while it speaks, and for a tail after,
/// captured audio is thrown away so the speakers never dictate into the
/// draft. Machine-wide, like the voice; the capture callback reads it.
///
/// Headset mode (a setting, off by default) opens the gate: the voice is in
/// the user's ears, not in the mic, so speech heard while it speaks is the
/// user talking over it — barge-in, which stops the voice
/// ([`SessionConfig::barge_in`]).
pub struct MuteGate {
    speaking: AtomicBool,
    /// Milliseconds after [`MuteGate::epoch`] until which the tail mutes.
    tail_until_ms: AtomicU64,
    epoch: std::sync::OnceLock<Instant>,
    /// The listening session in headset mode, 0 for none: only that session
    /// may close the gate again, so an old session ending late cannot undo
    /// the new one's mode.
    headset_session: AtomicU64,
}

/// The tail after the voice stops (the output device's buffer; step 0's host
/// probe may raise it).
pub const MUTE_TAIL: Duration = Duration::from_millis(300);

/// How long a segment that began while the voice spoke (Headset mode) must
/// have gone on after it opened — the voice is stopped at once, so its echo
/// dies within [`MUTE_TAIL`] — to count as the user talking over it. Shorter,
/// it is the voice's own words (an agent's text, attacker-influenced, heard
/// back on speakers: a lone "One.") and is dropped, not transcribed.
pub const BARGE_IN_MIN_MS: usize = 600;

impl MuteGate {
    pub const fn new() -> Self {
        Self {
            speaking: AtomicBool::new(false),
            tail_until_ms: AtomicU64::new(0),
            epoch: std::sync::OnceLock::new(),
            headset_session: AtomicU64::new(0),
        }
    }

    fn ms(&self, at: Instant) -> u64 {
        at.saturating_duration_since(*self.epoch.get_or_init(Instant::now)).as_millis() as u64
    }

    /// The voice started (`true`) or stopped (`false`) at `at`.
    pub fn set_speaking(&self, speaking: bool, at: Instant) {
        if !speaking {
            self.tail_until_ms.store(self.ms(at + MUTE_TAIL), Ordering::SeqCst);
        }
        self.speaking.store(speaking, Ordering::SeqCst);
    }

    /// Whether the voice is speaking now (the tail aside).
    pub fn speaking(&self) -> bool {
        self.speaking.load(Ordering::SeqCst)
    }

    /// Session `session` listens in headset mode (`on`), or has stopped
    /// (`off`; a no-op unless it is the session that turned it on).
    pub fn set_headset(&self, session: u64, on: bool) {
        if on {
            self.headset_session.store(session, Ordering::SeqCst);
        } else {
            let _ = self.headset_session.compare_exchange(session, 0, Ordering::SeqCst, Ordering::SeqCst);
        }
    }

    pub fn muted(&self, at: Instant) -> bool {
        if self.headset_session.load(Ordering::SeqCst) != 0 {
            return false;
        }
        self.speaking.load(Ordering::SeqCst) || self.ms(at) < self.tail_until_ms.load(Ordering::SeqCst)
    }
}

impl Default for MuteGate {
    fn default() -> Self {
        Self::new()
    }
}

pub static GATE: MuteGate = MuteGate::new();

/// Tests that set or read [`GATE`] (here and in `tts`) take turns with it.
#[cfg(test)]
pub(super) static GATE_SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// What the capture sends: 16 kHz mono audio, or why it stopped. `after_gap`
/// marks audio following samples the mute gate threw away.
pub enum Frames {
    Audio { samples: Vec<f32>, after_gap: bool },
    Failed(VoiceError),
}

/// The microphone, already opened. `start` begins delivering to `sink`;
/// dropping the source closes the stream.
pub trait AudioSource: Send + 'static {
    fn start(&mut self, sink: SyncSender<Frames>) -> Result<(), VoiceError>;
}

pub struct Transcript {
    pub text: String,
    /// Whisper's no-speech probability (the highest of the segment's windows).
    pub no_speech: f32,
    /// The whisper code the run decoded in (`"de"`), when known.
    pub lang: Option<&'static str>,
    /// True on the one final that locked the session's language
    /// (`lang::LangPicker`): the session announces it with `voice:lang`.
    pub locked: bool,
}

impl Transcript {
    /// No language, no lock: a plain answer.
    pub fn plain(text: String, no_speech: f32) -> Self {
        Self { text, no_speech, lang: None, locked: false }
    }
}

/// Speech to text, living on the worker thread (whisper's parameters are not
/// `Send`).
pub trait Transcriber {
    /// `partial`: a cheaper preview of a segment still open. A run gives up
    /// when the factory's `cancel` flag turns true (a final is due, or the
    /// session aborts); a cancelled run's result is thrown away.
    fn transcribe(&mut self, audio: &[f32], partial: bool) -> Result<Transcript, VoiceError>;

    /// A finished segment's one run. Only this may detect the language: the
    /// worker also calls `transcribe(.., false)` for a partial's seam
    /// prefix, so `partial` cannot mean "this is a final".
    fn transcribe_final(&mut self, audio: &[f32]) -> Result<Transcript, VoiceError> {
        self.transcribe(audio, false)
    }

    /// Whether a finished segment is speech at all (Silero, when installed).
    fn confirm_speech(&mut self, _audio: &[f32]) -> bool {
        true
    }

    /// The device this transcriber landed on, when it has one to report.
    fn device(&self) -> Option<VoiceDevice> {
        None
    }
}

/// Builds the session's [`Transcriber`] on the worker thread.
pub trait TranscriberFactory: Send + 'static {
    type T: Transcriber;
    /// `cancel` is the flag the transcriber's runs must give up on.
    fn load(self, config: &SessionConfig, cancel: Arc<AtomicBool>) -> Result<Self::T, VoiceError>;
}

/// A session's settings, checked by [`ListenRequest::validate`].
#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub session: u64,
    pub owner: Owner,
    pub mode: ListenMode,
    pub lang: String,
    /// The languages to pick among (whisper codes, primary subtags,
    /// deduplicated; empty means none, see `ListenRequest::validate`).
    pub langs: Vec<String>,
    /// Which candidate runs before any pick (only ever one of `langs`).
    pub fallback: Option<String>,
    pub end_silence_ms: u32,
    pub headset: bool,
    pub prompt: Option<String>,
    /// Stops the voice when speech starts while it speaks, in headset mode
    /// ([`super::tts::stop`]; a fake in tests). It stops the voice, never the
    /// agent's turn.
    pub barge_in: fn(),
    pub pacing: Pacing,
}

/// How often and over how much the live preview runs.
#[derive(Clone, Copy, Debug)]
pub struct Pacing {
    /// The next partial starts this long after the previous one finished,
    /// or half its run time if that is longer, up to `max_gap`: a GPU that
    /// answers in 100 ms is asked again after `min_gap`, a CPU that needs a
    /// second or two is left breathing.
    pub min_gap: Duration,
    pub max_gap: Duration,
    /// Audio after the committed text that makes the next seam worth
    /// committing (samples).
    pub commit_tail: usize,
}

impl Pacing {
    pub const LIVE: Self = Self {
        min_gap: Duration::from_millis(300),
        max_gap: Duration::from_millis(700),
        // A run over this much audio takes about 1.5 s on the CPU's `small`
        // model, about 0.2 s on a GPU (docs/done/voice_gpu_plan.md).
        commit_tail: 6 * RATE as usize,
    };

    fn gap_after(&self, took: Duration) -> Duration {
        (took / 2).clamp(self.min_gap, self.max_gap.max(self.min_gap))
    }
}

impl SessionConfig {
    pub fn from_request(session: u64, owner: Owner, req: &ListenRequest) -> Self {
        Self {
            session,
            owner,
            mode: req.mode,
            lang: req.lang.clone(),
            langs: req.langs.clone(),
            fallback: req.fallback.clone(),
            end_silence_ms: req.pause_ms,
            headset: req.headset,
            prompt: req.prompt.clone(),
            barge_in: super::tts::stop,
            pacing: Pacing::LIVE,
        }
    }
}

// ── Event payloads ────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LevelEvent {
    session: u64,
    /// 0–1 on the phone meter's scale (RMS × 4).
    level: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VadEventPayload {
    session: u64,
    segment: u64,
    state: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TextEvent<'a> {
    session: u64,
    segment: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    outcome: Option<FinalOutcome>,
    text: &'a str,
    /// The whisper code a transcribed final was decoded in.
    #[serde(skip_serializing_if = "Option::is_none")]
    lang: Option<&'static str>,
}

/// `voice:lang`: the session's language locked (candidate sessions only).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LangEvent {
    session: u64,
    lang: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum FinalOutcome { Transcribed, Filtered, Failed, Incomplete }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StateEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    discarded: Option<bool>,
    session: u64,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<VoiceError>,
    /// Where whisper runs, from the first state after the load on.
    #[serde(skip_serializing_if = "Option::is_none")]
    device: Option<VoiceDevice>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorEvent {
    session: u64,
    code: VoiceError,
}

// ── The session thread ────────────────────────────────────────────────────

/// The first partial of a segment waits for this much speech in it (the
/// segment opens with about 460 ms, so in practice at once)…
const FIRST_PARTIAL_SAMPLES: usize = 400 * RATE as usize / 1000;
/// …and a later one for this much new speech since the last.
const MIN_NEW_SPEECH_SAMPLES: usize = 100 * RATE as usize / 1000;
/// A seam is committed only with this much audio after it (not a pause that
/// is about to end the segment).
const COMMIT_MIN_AFTER_SAMPLES: usize = RATE as usize / 2;
/// `voice:level` at most this often (≤ 20 Hz).
const LEVEL_EVERY: Duration = Duration::from_millis(50);
/// A mic muted in the OS (or on its cable) still opens and delivers digital
/// silence: this long with every sample below one 16-bit step is "muted".
const SILENT_AFTER_SAMPLES: usize = 3 * RATE as usize;
const SILENT_PEAK: f32 = 1e-5;
/// After a stop, how long the queued finals may take.
const DRAIN_LIMIT: Duration = Duration::from_secs(30);

enum Job {
    /// `prefix`: audio up to a seam (and its end offset in the segment) to
    /// transcribe and commit first; `audio` is what follows.
    Partial { segment: u64, prefix: Option<(usize, Vec<f32>)>, audio: Vec<f32> },
    /// `echo`: the voice's own words heard back; answered empty, not transcribed.
    Final { segment: u64, audio: Vec<f32>, echo: bool },
}

enum Done {
    Loaded(Result<Option<VoiceDevice>, VoiceError>),
    Partial { segment: u64, prefix: Option<(usize, Result<Transcript, VoiceError>)>, outcome: Result<Transcript, VoiceError> },
    Final { segment: u64, outcome: Result<Transcript, VoiceError> },
}

fn worker<F: TranscriberFactory>(
    factory: F,
    config: SessionConfig,
    cancel: Arc<AtomicBool>,
    jobs: Receiver<Job>,
    done: Sender<Done>,
    shutdown: Arc<AtomicBool>,
) {
    let mut transcriber = match factory.load(&config, cancel.clone()) {
        Ok(t) => {
            let _ = done.send(Done::Loaded(Ok(t.device())));
            t
        }
        Err(e) => {
            let _ = done.send(Done::Loaded(Err(e)));
            return;
        }
    };
    while let Ok(job) = jobs.recv() {
        match job {
            Job::Final { segment, audio, echo } => {
                cancel.store(false, Ordering::SeqCst);
                if shutdown.load(Ordering::SeqCst) { break }
                let outcome = if !echo && transcriber.confirm_speech(&audio) {
                    transcriber.transcribe_final(&audio)
                } else {
                    Ok(Transcript::plain(String::new(), 1.0))
                };
                if done.send(Done::Final { segment, outcome }).is_err() {
                    return;
                }
            }
            // A final queued behind this partial already cancelled it. Still
            // answered, or the session would wait for it for ever.
            Job::Partial { .. } if shutdown.load(Ordering::SeqCst) => break,
            Job::Partial { segment, .. } if cancel.load(Ordering::SeqCst) => {
                if done.send(Done::Partial { segment, prefix: None, outcome: Err(VoiceError::ModelFailed) }).is_err() {
                    return;
                }
            }
            Job::Partial { segment, prefix, audio } => {
                // The seam's text is a keeper, so it gets the final's care
                // (temperature fallback); the tail is the cheap preview.
                let prefix = prefix.map(|(end, audio)| (end, transcriber.transcribe(&audio, false)));
                let outcome = transcriber.transcribe(&audio, true);
                if done.send(Done::Partial { segment, prefix, outcome }).is_err() {
                    return;
                }
            }
        }
    }
}

struct Listener {
    ctx: CoreCtx,
    config: SessionConfig,
    control: Arc<Control>,
    cancel: Arc<AtomicBool>,
    jobs: Sender<Job>,
    vad: Vad,
    device: Option<VoiceDevice>,
    segment: u64,
    /// Finals queued and not yet answered.
    pending_finals: Vec<u64>,
    partial_running: bool,
    partial_started: Instant,
    /// No partial before this, and none while one runs.
    next_partial: Instant,
    /// Speech in the open segment when the last partial was sent.
    partial_speech: usize,
    /// The open segment's text before its last committed seam, and the
    /// seam's offset into the segment's audio (see the module comment).
    committed_text: String,
    committed_samples: usize,
    level_sum: f32,
    level_n: usize,
    last_level: Instant,
    was_paused: bool,
    /// Samples in a row at digital silence, and whether the user was told.
    silent: usize,
    silent_told: bool,
    /// Samples taken in since the open segment began while the voice spoke
    /// in Headset mode (`None` for any other segment): see [`BARGE_IN_MIN_MS`].
    over_voice: Option<usize>,
}

impl Listener {
    fn to_owner<S: Serialize>(&self, event: &str, payload: S) {
        self.ctx.emit_to(self.config.owner.client(), event, payload);
    }

    fn state(&self, state: &'static str, reason: Option<VoiceError>) {
        let device = self.device.clone();
        self.ctx.emit(EV_STATE, StateEvent { session: self.config.session, state, reason, device, discarded: (state == "stopped" && self.control.aborted()).then_some(true) });
    }

    fn queue_final(&mut self, audio: Vec<f32>) {
        self.to_owner(EV_VAD, VadEventPayload { session: self.config.session, segment: self.segment, state: "end" });
        // Cancel a partial in flight: the final must not wait for it.
        self.cancel.store(true, Ordering::SeqCst);
        // A segment that began over the voice and ended with it was the
        // voice's own echo, not a barge-in: Headset mode drops it (gap 80).
        let echo = self.over_voice.take().is_some_and(|taken| {
            let silence = (self.config.end_silence_ms as usize).div_ceil(20) * (RATE as usize / 50);
            taken.saturating_sub(silence) < BARGE_IN_MIN_MS * RATE as usize / 1000
        });
        if self.jobs.send(Job::Final { segment: self.segment, audio, echo }).is_ok() {
            self.pending_finals.push(self.segment);
        } else {
            self.failed(self.segment, VoiceError::ModelFailed);
        }
    }

    fn failed(&self, segment: u64, code: VoiceError) {
        let session = self.config.session;
        self.to_owner(EV_ERROR, ErrorEvent { session, code });
        self.to_owner(EV_FINAL, TextEvent { session, segment, text: "", outcome: Some(FinalOutcome::Failed), lang: None });
    }

    /// Warns once when the mic has delivered only silence for a while, and
    /// says `listening` again when sound returns, which clears the warning.
    fn watch_silence(&mut self, samples: &[f32]) {
        if samples.iter().all(|s| s.abs() <= SILENT_PEAK) {
            self.silent += samples.len();
            if self.silent >= SILENT_AFTER_SAMPLES && !self.silent_told {
                self.silent_told = true;
                self.to_owner(EV_ERROR, ErrorEvent { session: self.config.session, code: VoiceError::MicSilent });
            }
        } else {
            self.silent = 0;
            if self.silent_told {
                self.silent_told = false;
                self.state("listening", None);
            }
        }
    }

    fn audio(&mut self, samples: &[f32], after_gap: bool) {
        if self.control.paused() {
            if !self.was_paused {
                self.was_paused = true;
                // An open segment is dropped, not sent: pausing means "not now".
                self.vad.reset();
                self.over_voice = None;
                self.state("paused", None);
            }
            return;
        }
        if self.was_paused {
            self.was_paused = false;
            self.silent = 0;
            self.state("listening", None);
        }
        self.watch_silence(samples);
        if after_gap {
            // The voice spoke over part of it: what was said before goes in.
            if let Some(audio) = self.vad.flush() {
                self.queue_final(audio);
            }
            self.vad.reset();
            self.over_voice = None;
        }
        self.level_sum += samples.iter().map(|s| s * s).sum::<f32>();
        self.level_n += samples.len();
        if self.last_level.elapsed() >= LEVEL_EVERY && self.level_n > 0 {
            let rms = (self.level_sum / self.level_n as f32).sqrt();
            self.to_owner(EV_LEVEL, LevelEvent { session: self.config.session, level: (rms * 4.0).min(1.0) });
            self.level_sum = 0.0;
            self.level_n = 0;
            self.last_level = Instant::now();
        }
        for event in self.vad.push(samples) {
            match event {
                VadEvent::Start => {
                    // Talking over the voice, with a headset: it stops.
                    if self.config.headset && GATE.speaking() {
                        (self.config.barge_in)();
                        self.over_voice = Some(0);
                    }
                    self.segment += 1;
                    // The first partial is due at once.
                    self.next_partial = Instant::now();
                    self.partial_speech = 0;
                    self.committed_text.clear();
                    self.committed_samples = 0;
                    self.to_owner(
                        EV_VAD,
                        VadEventPayload { session: self.config.session, segment: self.segment, state: "start" },
                    );
                }
                VadEvent::End(audio) => self.queue_final(audio),
            }
        }
        if let Some(taken) = self.over_voice.as_mut() {
            *taken += samples.len();
        }
        self.maybe_partial();
    }

    /// Starts the next preview run when one is due: none in flight, the gap
    /// passed, and speech that the last one did not hear.
    fn maybe_partial(&mut self) {
        if self.partial_running || Instant::now() < self.next_partial {
            return;
        }
        let Some(open) = self.vad.open_audio() else { return };
        let speech = open.len().saturating_sub(self.vad.trailing_silence());
        let heard = if self.partial_speech == 0 { FIRST_PARTIAL_SAMPLES } else { self.partial_speech + MIN_NEW_SPEECH_SAMPLES };
        if speech < heard {
            return;
        }
        let from = self.committed_samples.min(open.len());
        // The seam to commit: the latest one that leaves some audio after it,
        // once the uncommitted part has grown past `commit_tail`.
        let seam = (open.len() - from >= self.config.pacing.commit_tail)
            .then(|| {
                self.vad
                    .pause_marks()
                    .iter()
                    .rev()
                    .copied()
                    .find(|&m| m > from && m + COMMIT_MIN_AFTER_SAMPLES <= open.len())
            })
            .flatten();
        let job = match seam {
            Some(m) => Job::Partial { segment: self.segment, prefix: Some((m, open[from..m].to_vec())), audio: open[m..].to_vec() },
            None => Job::Partial { segment: self.segment, prefix: None, audio: open[from..].to_vec() },
        };
        if self.jobs.send(job).is_ok() {
            self.partial_running = true;
            self.partial_started = Instant::now();
            self.partial_speech = speech;
        }
    }

    fn done(&mut self, done: Done) {
        let session = self.config.session;
        match done {
            Done::Loaded(_) => {}
            Done::Partial { segment, prefix, outcome } => {
                self.partial_running = false;
                let gap = self.config.pacing.gap_after(self.partial_started.elapsed());
                self.next_partial = Instant::now() + gap;
                // Only while that segment is still the open one.
                if segment != self.segment || !self.vad.is_open() || self.cancel.load(Ordering::SeqCst) {
                    return;
                }
                let prompt = self.config.prompt.as_deref();
                let mut committed = None;
                if let Some((end, run)) = prefix {
                    // A seam that failed is tried again by the next partial;
                    // this one says nothing rather than drop the words before it.
                    let Ok(t) = run else { return };
                    let piece = phantom::keep(&t.text, t.no_speech, prompt);
                    committed = Some((end, join(&self.committed_text, piece.as_deref())));
                }
                let Ok(t) = outcome else { return };
                if let Some((end, text)) = committed {
                    self.committed_samples = end;
                    self.committed_text = text;
                }
                // Phantom filtering applies to the tail as to a final: a
                // silent stretch must not write "Thank you." into the field.
                let tail = phantom::keep(&t.text, t.no_speech, prompt);
                let text = join(&self.committed_text, tail.as_deref());
                if !text.is_empty() {
                    self.to_owner(EV_PARTIAL, TextEvent { session, segment, text: &text, outcome: None, lang: None });
                }
            }
            Done::Final { segment, outcome } => {
                let Some(index) = self.pending_finals.iter().position(|id| *id == segment) else { return };
                self.pending_finals.remove(index);
                if self.control.aborted() { return }
                match outcome {
                    Ok(t) => {
                        let text = phantom::keep(&t.text, t.no_speech, self.config.prompt.as_deref());
                        let outcome = if text.is_some() { FinalOutcome::Transcribed } else { FinalOutcome::Filtered };
                        // A language only goes with text that was kept; the
                        // one that locked says so first, once.
                        let lang = text.as_ref().and(t.lang);
                        if let Some(lang) = lang.filter(|_| t.locked) {
                            self.to_owner(EV_LANG, LangEvent { session, lang });
                        }
                        self.to_owner(EV_FINAL, TextEvent { session, segment, text: text.as_deref().unwrap_or(""), outcome: Some(outcome), lang });
                    }
                    Err(e) => self.failed(segment, e),
                }
            }
        }
    }
}

/// `head` and `tail` as one text.
fn join(head: &str, tail: Option<&str>) -> String {
    match (head.is_empty(), tail) {
        (_, None) => head.to_string(),
        (true, Some(t)) => t.to_string(),
        (false, Some(t)) => format!("{head} {t}"),
    }
}

/// The mute gate held open for a headset session, closed again however the
/// session ends.
struct HeadsetMode(u64);

impl HeadsetMode {
    fn on(session: u64) -> Self {
        GATE.set_headset(session, true);
        Self(session)
    }
}

impl Drop for HeadsetMode {
    fn drop(&mut self) {
        GATE.set_headset(self.0, false);
    }
}

/// The session thread. Returns when the session stopped and its queued
/// finals were answered (or it was aborted).
pub fn run<S: AudioSource, F: TranscriberFactory>(
    ctx: CoreCtx,
    config: SessionConfig,
    control: Arc<Control>,
    source: S,
    factory: F,
) {
    run_with_drain_limit(ctx, config, control, source, factory, DRAIN_LIMIT);
}

fn run_with_drain_limit<S: AudioSource, F: TranscriberFactory>(
    ctx: CoreCtx, config: SessionConfig, control: Arc<Control>, mut source: S, factory: F, drain_limit: Duration,
) {
    let session = config.session;
    // Headset mode opens the mute gate for as long as this session runs.
    let _headset = config.headset.then(|| HeadsetMode::on(session));
    let cancel = Arc::new(AtomicBool::new(false));
    let (jobs_tx, jobs_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let mut listener = Listener {
        ctx: ctx.clone(),
        vad: Vad::new(VadConfig::new(config.end_silence_ms)),
        config: config.clone(),
        control: control.clone(),
        cancel: cancel.clone(),
        jobs: jobs_tx,
        device: None,
        segment: 0,
        pending_finals: Vec::new(),
        partial_running: false,
        partial_started: Instant::now(),
        next_partial: Instant::now(),
        partial_speech: 0,
        committed_text: String::new(),
        committed_samples: 0,
        level_sum: 0.0,
        level_n: 0,
        last_level: Instant::now(),
        was_paused: false,
        silent: 0,
        silent_told: false,
        over_voice: None,
    };
    listener.state("preparing", None);

    // The abort switch reaches whisper through `cancel`, checked between its
    // encoder and decoder steps.
    let worker_cancel = cancel.clone();
    let shutdown = Arc::new(AtomicBool::new(false));
    let worker_shutdown = shutdown.clone();
    let spawned = std::thread::Builder::new()
        .name(format!("voice-stt-{session}"))
        .spawn(move || worker(factory, config, worker_cancel, jobs_rx, done_tx, worker_shutdown));
    if spawned.is_err() {
        listener.state("stopped", Some(VoiceError::ModelFailed));
        return;
    }
    let loaded = loop {
        if control.aborted() {
            shutdown.store(true, Ordering::SeqCst);
            cancel.store(true, Ordering::SeqCst);
            listener.state("stopped", None);
            return;
        }
        match done_rx.recv_timeout(Duration::from_millis(50)) {
            Ok(Done::Loaded(result)) => break result,
            Ok(_) => {}
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break Err(VoiceError::ModelFailed),
        }
    };
    match loaded {
        Ok(device) => listener.device = device,
        Err(e) => {
            listener.to_owner(EV_ERROR, ErrorEvent { session, code: e });
            listener.state("stopped", Some(e));
            return;
        }
    }

    let (frames_tx, frames_rx) = mpsc::sync_channel(64);
    if let Err(e) = source.start(frames_tx) {
        listener.to_owner(EV_ERROR, ErrorEvent { session, code: e });
        listener.state("stopped", Some(e));
        return;
    }
    if control.paused() {
        listener.was_paused = true;
        listener.state("paused", None);
    } else {
        listener.state("listening", None);
    }

    let mut reason = None;
    'capture: while !control.stopped() {
        match frames_rx.recv_timeout(Duration::from_millis(50)) {
            Ok(Frames::Audio { samples, after_gap }) => listener.audio(&samples, after_gap),
            Ok(Frames::Failed(e)) => {
                listener.to_owner(EV_ERROR, ErrorEvent { session, code: e });
                reason = Some(e);
                break;
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                reason = Some(VoiceError::DeviceFailed);
                break;
            }
        }
        loop {
            match done_rx.try_recv() {
                Ok(done) => listener.done(done),
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => {
                    reason = Some(VoiceError::ModelFailed);
                    break 'capture;
                }
            }
        }
    }
    drop(source);

    if !control.aborted() {
        // What was said before the stop still goes into the draft.
        if !control.paused() {
            if let Some(audio) = listener.vad.flush() {
                listener.queue_final(audio);
            }
        }
        let deadline = Instant::now() + drain_limit;
        while !listener.pending_finals.is_empty() && !control.aborted() && Instant::now() < deadline {
            match done_rx.recv_timeout(Duration::from_millis(50)) {
                Ok(done) => listener.done(done),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        if !control.aborted() {
            for segment in std::mem::take(&mut listener.pending_finals) {
                listener.to_owner(EV_FINAL, TextEvent { session, segment, text: "", outcome: Some(FinalOutcome::Incomplete), lang: None });
            }
        }
    }
    shutdown.store(true, Ordering::SeqCst);
    cancel.store(true, Ordering::SeqCst);
    listener.state("stopped", reason);
}

#[cfg(test)]
mod tests;
