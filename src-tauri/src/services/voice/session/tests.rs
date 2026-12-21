use super::super::vad::tests::{hiss, tone};
use super::*;
use app_core::sync::LockExt;
use app_core::{Caller, ClientId, CoreState, RecordingEvents};
use std::sync::Mutex;

fn ctx(events: Arc<RecordingEvents>) -> CoreCtx {
    CoreCtx::new(Arc::new(CoreState::new()), events, Caller::System)
}

fn config(session: u64) -> SessionConfig {
    SessionConfig {
        session,
        owner: Owner::Tab { client: ClientId::new("main"), key: "tab-1".into() },
        mode: ListenMode::Dictate,
        lang: "en".into(),
        langs: Vec::new(),
        fallback: None,
        end_silence_ms: 700,
        headset: false,
        prompt: None,
        barge_in: || {},
        pacing: Pacing::LIVE,
    }
}

/// Plays `audio` in 10 ms pieces, then keeps the stream open silently.
struct FakeSource {
    audio: Vec<f32>,
    gap_at: Option<usize>,
    fail_start: Option<VoiceError>,
    /// Sleep after each 10 ms piece, to play it at a chosen speed.
    pace: Option<Duration>,
}

impl AudioSource for FakeSource {
    fn start(&mut self, sink: SyncSender<Frames>) -> Result<(), VoiceError> {
        if let Some(e) = self.fail_start {
            return Err(e);
        }
        let audio = std::mem::take(&mut self.audio);
        let gap_at = self.gap_at;
        let pace = self.pace;
        std::thread::spawn(move || {
            for (i, piece) in audio.chunks(160).enumerate() {
                let after_gap = gap_at == Some(i);
                if sink.send(Frames::Audio { samples: piece.to_vec(), after_gap }).is_err() {
                    return;
                }
                if let Some(pace) = pace {
                    std::thread::sleep(pace);
                }
            }
            // Hold the stream open with silence until the session drops it.
            while sink.send(Frames::Audio { samples: vec![0.0; 160], after_gap: false }).is_ok() {
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        Ok(())
    }
}

/// Each run's audio length and whether it was a partial.
type Calls = Arc<Mutex<Vec<(usize, bool)>>>;

/// Answers each run with its text and the number of final runs so far (the
/// previews, which start at once, do not move it), counting every run.
struct FakeFactory {
    fail: Option<VoiceError>,
    calls: Calls,
    text: &'static str,
}

struct FakeTranscriber {
    calls: Calls,
    text: &'static str,
}

impl Transcriber for FakeTranscriber {
    fn transcribe(&mut self, audio: &[f32], partial: bool) -> Result<Transcript, VoiceError> {
        let mut calls = self.calls.lock().unwrap();
        calls.push((audio.len(), partial));
        // A tag is whisper's whole answer; words get the call's number.
        // "#len": one word per 20 ms of audio, so a text shows how much
        // audio it was made from.
        let text = if self.text == "#len" {
            vec!["w"; audio.len() / 320].join(" ")
        } else if self.text.starts_with('[') { self.text.to_string() } else { format!("{} {}", self.text, calls.iter().filter(|(_, partial)| !partial).count()) };
        Ok(Transcript::plain(text, 0.0))
    }
}

impl TranscriberFactory for FakeFactory {
    type T = FakeTranscriber;
    fn load(self, _config: &SessionConfig, _cancel: Arc<AtomicBool>) -> Result<FakeTranscriber, VoiceError> {
        match self.fail {
            Some(e) => Err(e),
            None => Ok(FakeTranscriber { calls: self.calls, text: self.text }),
        }
    }
}

fn factory() -> (FakeFactory, Calls) {
    let calls = Arc::new(Mutex::new(Vec::new()));
    (FakeFactory { fail: None, calls: calls.clone(), text: "words" }, calls)
}

fn speech() -> Vec<f32> {
    let mut audio = hiss(500);
    audio.extend(tone(800, 220.0, 0.2));
    audio.extend(hiss(1000));
    audio
}

fn wait_for(events: &RecordingEvents, event: &str, n: usize) {
    // Generous: paced sources sleep per piece, and under the full suite's
    // load those sleeps overshoot; the tests check order, not speed.
    let deadline = Instant::now() + Duration::from_secs(30);
    while events.payloads(event).len() < n {
        assert!(Instant::now() < deadline, "timed out waiting for {n} × {event}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn spawn<S: AudioSource, F: TranscriberFactory>(
    events: &Arc<RecordingEvents>,
    cfg: SessionConfig,
    source: S,
    factory: F,
) -> (Arc<Control>, std::thread::JoinHandle<()>) {
    let control = Arc::new(Control::default());
    let ctx = ctx(events.clone());
    let c = control.clone();
    (control, std::thread::spawn(move || run(ctx, cfg, c, source, factory)))
}

#[test]
fn a_headset_session_opens_the_gate_until_it_ends() {
    let gate = MuteGate::new();
    let t0 = Instant::now();
    gate.set_speaking(true, t0);
    assert!(gate.muted(t0));
    gate.set_headset(5, true);
    assert!(!gate.muted(t0), "the voice is in the ears, not the mic");
    // An older session ending late leaves the newer one's mode alone.
    gate.set_headset(4, false);
    assert!(!gate.muted(t0));
    gate.set_headset(5, false);
    assert!(gate.muted(t0));
}

static BARGED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn count_barge_in() {
    BARGED.fetch_add(1, Ordering::SeqCst);
}

/// Runs `speech()` through a session while the voice speaks; how many
/// times it barged in.
fn barge_ins(headset: bool) -> usize {
    let _serial = GATE_SERIAL.lock_ok();
    BARGED.store(0, Ordering::SeqCst);
    GATE.set_speaking(true, Instant::now());
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let cfg = SessionConfig { headset, barge_in: count_barge_in, ..config(9) };
    let (control, thread) = spawn(&events, cfg, FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    assert!(GATE.muted(Instant::now()), "the ended session closed the gate again");
    GATE.set_speaking(false, Instant::now());
    BARGED.load(Ordering::SeqCst)
}

/// Runs `audio` through a Headset session while the voice speaks (the
/// fake barge-in does not stop it): the final's text and the number of
/// transcriptions run.
fn headset_final(audio: Vec<f32>) -> (String, usize) {
    let _serial = GATE_SERIAL.lock_ok();
    GATE.set_speaking(true, Instant::now());
    let events = RecordingEvents::new();
    let (factory, calls) = factory();
    let cfg = SessionConfig { headset: true, barge_in: count_barge_in, ..config(9) };
    let (control, thread) = spawn(&events, cfg, FakeSource { audio, gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    GATE.set_speaking(false, Instant::now());
    let text = events.payloads(EV_FINAL)[0]["text"].as_str().unwrap().to_string();
    let ran = calls.lock().unwrap().iter().filter(|(_, partial)| !partial).count();
    (text, ran)
}

#[test]
fn headset_mode_drops_a_segment_that_began_over_the_voice_and_ended_with_it() {
    // 300 ms of tone opens a segment (260 ms of speech) and is over as
    // the voice's echo would be: the user did not talk over it.
    let mut echo = hiss(500);
    echo.extend(tone(330, 220.0, 0.2));
    echo.extend(hiss(1000));
    assert_eq!(headset_final(echo), (String::new(), 0), "the voice's own words are not transcribed");
    // Speech that goes on well past the voice's stop is a barge-in: kept.
    let mut spoken = hiss(500);
    spoken.extend(tone(1600, 220.0, 0.2));
    spoken.extend(hiss(1000));
    let (text, ran) = headset_final(spoken);
    assert_eq!((text.as_str(), ran), ("words 1", 1));
}

#[test]
fn talking_over_the_voice_with_a_headset_stops_it() {
    assert_eq!(barge_ins(true), 1);
    assert_eq!(barge_ins(false), 0, "without a headset only the key interrupts");
}

#[test]
fn speech_becomes_one_final_for_the_owner_only() {
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let (control, thread) = spawn(&events, config(7), FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    let all = events.take();
    let finals: Vec<_> = all.iter().filter(|e| e.event == EV_FINAL).collect();
    assert_eq!(finals.len(), 1);
    assert_eq!(finals[0].client.as_ref().map(ClientId::as_str), Some("main"));
    let payload: serde_json::Value = serde_json::from_str(&finals[0].payload).unwrap();
    assert_eq!(payload, serde_json::json!({ "session": 7, "segment": 1, "text": "words 1", "outcome": "transcribed" }));
    let vad: Vec<serde_json::Value> =
        all.iter().filter(|e| e.event == EV_VAD).map(|e| serde_json::from_str(&e.payload).unwrap()).collect();
    assert_eq!(vad[0]["state"], "start");
    assert_eq!(vad[1]["state"], "end");
    assert!(all.iter().filter(|e| e.event == EV_LEVEL).all(|e| e.client.is_some()));
    let states: Vec<String> = all
        .iter()
        .filter(|e| e.event == EV_STATE)
        .map(|e| {
            assert!(e.client.is_none(), "state is broadcast");
            serde_json::from_str::<serde_json::Value>(&e.payload).unwrap()["state"].as_str().unwrap().to_string()
        })
        .collect();
    assert_eq!(states, ["preparing", "listening", "stopped"]);
}

fn payloads_of(all: &[app_core::ctx::RecordedEvent], event: &str) -> Vec<serde_json::Value> {
    all.iter().filter(|e| e.event == event).map(|e| serde_json::from_str(&e.payload).unwrap()).collect()
}

fn words(event: &serde_json::Value) -> usize {
    event["text"].as_str().unwrap().split_whitespace().count()
}

/// 10 s of speech in five phrases with 500 ms seams, then the closing silence.
fn phrases() -> Vec<f32> {
    let mut audio = hiss(500);
    for i in 0..5 {
        audio.extend(tone(1500, 200.0 + 20.0 * i as f32, 0.2));
        audio.extend(hiss(500));
    }
    audio.extend(hiss(1000));
    audio
}

#[test]
fn every_partial_is_the_whole_open_segment_and_none_follows_its_final() {
    let events = RecordingEvents::new();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let factory = FakeFactory { fail: None, calls: calls.clone(), text: "#len" };
    // Back to back previews, and a seam committed once 3 s have gathered.
    let pacing = Pacing { min_gap: Duration::ZERO, max_gap: Duration::ZERO, commit_tail: 3 * RATE as usize };
    let cfg = SessionConfig { pacing, ..config(4) };
    let source = FakeSource { audio: phrases(), gap_at: None, fail_start: None, pace: Some(Duration::from_millis(2)) };
    let (control, thread) = spawn(&events, cfg, source, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();

    let all = events.take();
    let last_partial = all.iter().rposition(|e| e.event == EV_PARTIAL).expect("partials");
    let final_at = all.iter().position(|e| e.event == EV_FINAL).unwrap();
    assert!(last_partial < final_at, "a partial arrived after its segment's final");

    let partials = payloads_of(&all, EV_PARTIAL);
    let final_words = words(&payloads_of(&all, EV_FINAL)[0]);
    let counts: Vec<usize> = partials.iter().map(words).collect();
    assert!(partials.iter().all(|p| p["segment"] == 1 && p["session"] == 4));
    assert!(counts.windows(2).all(|w| w[0] <= w[1]), "a partial lost words: {counts:?}");
    assert!(counts.iter().all(|c| *c <= final_words), "{counts:?} vs final {final_words}");
    // A tail-only preview (the old 5 s) could not reach this far.
    assert!(*counts.last().unwrap() * 100 >= final_words * 80, "{counts:?} vs final {final_words}");
    // The first one is out within a second of speech.
    assert!(counts[0] <= 50, "{counts:?}");

    // Whole segment, still bounded: a seam was transcribed once (a
    // non-partial run besides the final) and previews ran on what follows.
    let calls = calls.lock().unwrap().clone();
    assert!(calls.iter().filter(|(_, partial)| !partial).count() >= 2, "{calls:?}");
    let longest_tail = calls.iter().filter(|(_, partial)| *partial).map(|(n, _)| *n).max().unwrap();
    assert!(longest_tail < final_words * 320 * 7 / 10, "tails kept growing: {longest_tail} of {}", final_words * 320);
}

#[test]
fn the_first_partial_comes_while_the_user_is_still_talking() {
    let events = RecordingEvents::new();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let factory = FakeFactory { fail: None, calls, text: "#len" };
    let mut audio = hiss(500);
    audio.extend(tone(2000, 220.0, 0.2));
    audio.extend(hiss(1000));
    let source = FakeSource { audio, gap_at: None, fail_start: None, pace: Some(Duration::from_millis(2)) };
    let (control, thread) = spawn(&events, config(1), source, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    let all = events.take();
    let first = all.iter().position(|e| e.event == EV_PARTIAL).expect("a partial");
    assert!(first < all.iter().position(|e| e.event == EV_FINAL).unwrap());
    let text = &payloads_of(&all, EV_PARTIAL)[0];
    assert!(words(text) <= 40, "the first preview heard {} words (20 ms each)", words(text));
}

#[test]
fn a_phantom_partial_writes_nothing() {
    let events = RecordingEvents::new();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let factory = FakeFactory { fail: None, calls: calls.clone(), text: "[BLANK_AUDIO]" };
    let source = FakeSource { audio: phrases(), gap_at: None, fail_start: None, pace: Some(Duration::from_millis(2)) };
    let (control, thread) = spawn(&events, config(1), source, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    assert!(calls.lock().unwrap().iter().any(|(_, partial)| *partial), "previews did run");
    assert!(events.payloads(EV_PARTIAL).is_empty());
}

#[test]
fn the_gap_follows_how_long_the_device_takes_within_bounds() {
    let p = Pacing::LIVE;
    assert_eq!(p.gap_after(Duration::from_millis(80)), Duration::from_millis(300));
    assert_eq!(p.gap_after(Duration::from_millis(800)), Duration::from_millis(400));
    assert_eq!(p.gap_after(Duration::from_secs(5)), Duration::from_millis(700));
    let now = Pacing { min_gap: Duration::ZERO, max_gap: Duration::ZERO, ..p };
    assert_eq!(now.gap_after(Duration::from_secs(1)), Duration::ZERO);
}

#[test]
fn joining_committed_text_and_a_tail() {
    assert_eq!(join("", Some("b")), "b");
    assert_eq!(join("a", Some("b")), "a b");
    assert_eq!(join("a", None), "a");
    assert_eq!(join("", None), "");
}

#[test]
fn stopping_mid_sentence_still_transcribes_it() {
    let events = RecordingEvents::new();
    let (factory, calls) = factory();
    let mut audio = hiss(500);
    audio.extend(tone(600, 220.0, 0.2));
    let (control, thread) = spawn(&events, config(1), FakeSource { audio, gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_VAD, 1);
    // Let the rest of the tone reach the detector.
    std::thread::sleep(Duration::from_millis(200));
    control.stop();
    thread.join().unwrap();
    assert_eq!(events.payloads(EV_FINAL).len(), 1);
    assert!(calls.lock().unwrap().iter().any(|(_, partial)| !partial));
}

#[test]
fn an_abort_sends_nothing_more() {
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let mut audio = hiss(500);
    audio.extend(tone(600, 220.0, 0.2));
    let (control, thread) = spawn(&events, config(1), FakeSource { audio, gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_VAD, 1);
    control.abort();
    thread.join().unwrap();
    assert!(events.payloads(EV_FINAL).is_empty());
    assert_eq!(events.payloads(EV_STATE).last().unwrap()["state"], "stopped");
}

#[test]
fn a_paused_session_hears_nothing() {
    let events = RecordingEvents::new();
    let (factory, calls) = factory();
    let control = Arc::new(Control::default());
    control.set_paused(true);
    let (ctx, c) = (ctx(events.clone()), control.clone());
    let source = FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None };
    let thread = std::thread::spawn(move || run(ctx, config(1), c, source, factory));
    wait_for(&events, EV_STATE, 2);
    std::thread::sleep(Duration::from_millis(300));
    control.stop();
    thread.join().unwrap();
    assert!(calls.lock().unwrap().is_empty());
    assert!(events.payloads(EV_VAD).is_empty());
    let states: Vec<_> = events.payloads(EV_STATE).iter().map(|s| s["state"].clone()).collect();
    assert_eq!(states, ["preparing", "paused", "stopped"]);
}

#[test]
fn a_muted_mic_is_warned_about_once_and_keeps_listening() {
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let source = FakeSource { audio: vec![0.0; 4 * RATE as usize], gap_at: None, fail_start: None, pace: None };
    let (control, thread) = spawn(&events, config(3), source, factory);
    wait_for(&events, EV_ERROR, 1);
    std::thread::sleep(Duration::from_millis(200));
    control.stop();
    thread.join().unwrap();
    let errors = events.payloads(EV_ERROR);
    assert_eq!(errors, [serde_json::json!({ "session": 3, "code": "mic-silent" })]);
    let states: Vec<_> = events.payloads(EV_STATE).iter().map(|s| s["state"].clone()).collect();
    assert_eq!(states, ["preparing", "listening", "stopped"]);
    assert!(events.payloads(EV_STATE).last().unwrap().get("reason").is_none());
}

#[test]
fn sound_after_the_warning_says_listening_again() {
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let mut audio = vec![0.0; 3 * RATE as usize + 1600];
    audio.extend(tone(300, 220.0, 0.2));
    let (control, thread) = spawn(&events, config(3), FakeSource { audio, gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_STATE, 3);
    control.stop();
    thread.join().unwrap();
    assert_eq!(events.payloads(EV_ERROR).len(), 1);
    let states: Vec<_> = events.payloads(EV_STATE).iter().map(|s| s["state"].clone()).collect();
    assert_eq!(states[..3], ["preparing", "listening", "listening"]);
}

#[test]
fn audio_after_the_voice_spoke_ends_the_open_segment() {
    let events = RecordingEvents::new();
    let (factory, _) = factory();
    let mut audio = hiss(500);
    audio.extend(tone(600, 220.0, 0.2));
    // The gate threw samples away here; then more speech.
    let gap = audio.len() / 160;
    audio.extend(tone(600, 220.0, 0.2));
    audio.extend(hiss(1000));
    let (control, thread) = spawn(&events, config(1), FakeSource { audio, gap_at: Some(gap), fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 2);
    control.stop();
    thread.join().unwrap();
    let segments: Vec<_> = events.payloads(EV_FINAL).iter().map(|f| f["segment"].clone()).collect();
    assert_eq!(segments, [1, 2]);
}

/// Logs which entry point each run came through; its finals answer with a
/// language, and the `locks_on`-th one says it locked.
struct LangFactory {
    log: Arc<Mutex<Vec<&'static str>>>,
    text: &'static str,
    locks_on: usize,
}

struct LangFake {
    log: Arc<Mutex<Vec<&'static str>>>,
    text: &'static str,
    locks_on: usize,
    finals: usize,
}

impl TranscriberFactory for LangFactory {
    type T = LangFake;
    fn load(self, _config: &SessionConfig, _cancel: Arc<AtomicBool>) -> Result<LangFake, VoiceError> {
        Ok(LangFake { log: self.log, text: self.text, locks_on: self.locks_on, finals: 0 })
    }
}

impl Transcriber for LangFake {
    fn transcribe(&mut self, audio: &[f32], partial: bool) -> Result<Transcript, VoiceError> {
        self.log.lock().unwrap().push(if partial { "partial" } else { "seam" });
        Ok(Transcript::plain(vec!["w"; audio.len() / 320].join(" "), 0.0))
    }

    fn transcribe_final(&mut self, _audio: &[f32]) -> Result<Transcript, VoiceError> {
        self.log.lock().unwrap().push("final");
        self.finals += 1;
        Ok(Transcript { text: self.text.into(), no_speech: 0.0, lang: Some("de"), locked: self.finals == self.locks_on })
    }
}

/// Two segments, the voice having spoken over the audio between them
/// (the gate threw samples away at the returned piece).
fn two_segments() -> (Vec<f32>, usize) {
    let mut audio = hiss(500);
    audio.extend(tone(600, 220.0, 0.2));
    let gap = audio.len() / 160;
    audio.extend(tone(600, 220.0, 0.2));
    audio.extend(hiss(1000));
    (audio, gap)
}

#[test]
fn a_final_carries_its_language_and_the_locking_one_announces_it_first_once() {
    let events = RecordingEvents::new();
    let log = Arc::new(Mutex::new(Vec::new()));
    let factory = LangFactory { log: log.clone(), text: "Hallo Welt", locks_on: 1 };
    let (audio, gap) = two_segments();
    let (control, thread) = spawn(&events, config(5), FakeSource { audio, gap_at: Some(gap), fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 2);
    control.stop();
    thread.join().unwrap();
    let all = events.take();
    let order: Vec<&str> = all.iter().map(|e| e.event.as_str()).filter(|e| [EV_LANG, EV_FINAL].contains(e)).collect();
    assert_eq!(order, [EV_LANG, EV_FINAL, EV_FINAL], "voice:lang once, just before the final that locked");
    let lang = &all.iter().find(|e| e.event == EV_LANG).unwrap();
    assert_eq!(lang.client.as_ref().map(ClientId::as_str), Some("main"), "to the owner");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&lang.payload).unwrap(), serde_json::json!({ "session": 5, "lang": "de" }));
    for f in payloads_of(&all, EV_FINAL) {
        assert_eq!((f["outcome"].as_str(), f["lang"].as_str()), (Some("transcribed"), Some("de")), "{f}");
    }
}

#[test]
fn a_filtered_final_has_no_language_and_never_announces_one() {
    let events = RecordingEvents::new();
    let log = Arc::new(Mutex::new(Vec::new()));
    let factory = LangFactory { log, text: "[BLANK_AUDIO]", locks_on: 1 };
    let (control, thread) = spawn(&events, config(5), FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    assert!(events.payloads(EV_LANG).is_empty());
    let f = &events.payloads(EV_FINAL)[0];
    assert_eq!(f["outcome"], "filtered");
    assert!(f.get("lang").is_none(), "{f}");
}

#[test]
fn a_failed_final_has_no_language() {
    let events = RecordingEvents::new();
    let (send, results) = mpsc::channel();
    send.send(Err(VoiceError::ModelFailed)).unwrap();
    let (control, thread) =
        spawn(&events, config(5), FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, ControlledFinals { results });
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    assert!(events.payloads(EV_LANG).is_empty());
    assert!(events.payloads(EV_FINAL)[0].get("lang").is_none());
}

#[test]
fn only_a_final_may_detect_a_seam_prefix_and_a_partial_never_do() {
    let events = RecordingEvents::new();
    let log = Arc::new(Mutex::new(Vec::new()));
    let factory = LangFactory { log: log.clone(), text: "Hallo Welt", locks_on: 1 };
    let pacing = Pacing { min_gap: Duration::ZERO, max_gap: Duration::ZERO, commit_tail: 3 * RATE as usize };
    let cfg = SessionConfig { pacing, ..config(4) };
    let source = FakeSource { audio: phrases(), gap_at: None, fail_start: None, pace: Some(Duration::from_millis(2)) };
    let (control, thread) = spawn(&events, cfg, source, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    let log = log.lock().unwrap().clone();
    assert_eq!(log.iter().filter(|c| **c == "final").count(), 1, "{log:?}");
    assert!(log.contains(&"partial") && log.contains(&"seam"), "previews and a seam ran: {log:?}");
}

#[test]
fn a_model_that_will_not_load_stops_the_session() {
    let events = RecordingEvents::new();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let factory = FakeFactory { fail: Some(VoiceError::ModelFailed), calls, text: "" };
    let (_control, thread) = spawn(&events, config(3), FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, factory);
    thread.join().unwrap();
    assert_eq!(events.payloads(EV_ERROR), [serde_json::json!({ "session": 3, "code": "model-failed" })]);
    assert_eq!(
        events.payloads(EV_STATE).last().unwrap(),
        &serde_json::json!({ "session": 3, "state": "stopped", "reason": "model-failed" })
    );
}

struct ControlledFinals {
    results: Receiver<Result<Transcript, VoiceError>>,
}

impl TranscriberFactory for ControlledFinals {
    type T = Self;
    fn load(self, _: &SessionConfig, _: Arc<AtomicBool>) -> Result<Self, VoiceError> {
        Ok(self)
    }
}

impl Transcriber for ControlledFinals {
    fn transcribe(&mut self, _: &[f32], partial: bool) -> Result<Transcript, VoiceError> {
        if partial { return Ok(Transcript::plain(String::new(), 1.0)) }
        self.results.recv().unwrap_or(Err(VoiceError::ModelFailed))
    }
}

#[test]
fn stop_deadline_settles_only_outstanding_finals_before_stopped() {
    let events = RecordingEvents::new();
    let control = Arc::new(Control::default());
    let (send, results) = mpsc::channel();
    send.send(Ok(Transcript::plain("first".into(), 0.0))).unwrap();
    let mut audio = speech();
    audio.extend(speech());
    let source = FakeSource { audio, gap_at: None, fail_start: None, pace: None };
    let context = ctx(events.clone());
    let worker_control = control.clone();
    let thread = std::thread::spawn(move || run_with_drain_limit(context, config(11), worker_control,
        source, ControlledFinals { results }, Duration::from_millis(20)));
    wait_for(&events, EV_FINAL, 1);
    wait_for(&events, EV_VAD, 4);
    control.stop();
    thread.join().unwrap();
    drop(send);
    let finals = events.payloads(EV_FINAL);
    assert_eq!(finals.len(), 2);
    assert_eq!(finals[0]["text"], "first");
    assert_eq!(finals[1], serde_json::json!({"session": 11, "segment": 2, "text": "", "outcome": "incomplete"}));
    assert_eq!(events.take().last().unwrap().event, EV_STATE);
}

#[test]
fn decoder_error_identifies_the_segment_and_reports_the_detail_once() {
    let events = RecordingEvents::new();
    let (send, results) = mpsc::channel();
    send.send(Err(VoiceError::ModelFailed)).unwrap();
    let source = FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None };
    let (control, worker) = spawn(&events, config(11), source, ControlledFinals { results });
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    worker.join().unwrap();
    assert_eq!(events.payloads(EV_ERROR).len(), 1);
    assert_eq!(events.payloads(EV_FINAL)[0], serde_json::json!({"session": 11, "segment": 1, "text": "", "outcome": "failed"}));
}

#[test]
fn a_phantom_final_is_sent_empty() {
    let events = RecordingEvents::new();
    let calls = Arc::new(Mutex::new(Vec::new()));
    let factory = FakeFactory { fail: None, calls, text: "[BLANK_AUDIO]" };
    let (control, thread) = spawn(&events, config(1), FakeSource { audio: speech(), gap_at: None, fail_start: None, pace: None }, factory);
    wait_for(&events, EV_FINAL, 1);
    control.stop();
    thread.join().unwrap();
    assert_eq!(events.payloads(EV_FINAL)[0]["text"], "");
    assert_eq!(events.payloads(EV_FINAL)[0]["outcome"], "filtered");
}

#[test]
fn the_gate_mutes_while_speaking_and_for_the_tail() {
    let gate = MuteGate::new();
    let t0 = Instant::now();
    assert!(!gate.muted(t0));
    gate.set_speaking(true, t0);
    assert!(gate.muted(t0 + Duration::from_secs(5)));
    let end = t0 + Duration::from_secs(6);
    gate.set_speaking(false, end);
    assert!(gate.muted(end + Duration::from_millis(250)));
    assert!(!gate.muted(end + MUTE_TAIL + Duration::from_millis(10)));
}
