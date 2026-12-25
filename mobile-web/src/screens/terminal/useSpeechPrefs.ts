// The phone chat's speech settings, as its view menu shows them: read aloud,
// the speech service or the phone's own recognizer, and the language of both.
import { useEffect, useState } from "react";
import { readFlag } from "../../prefs";
import { readSpeechLang, speechTag, type SpeechLang } from "../../speechLang";
import { onDeviceSpeechAsked, speechRecognitionConstructor } from "../../voiceInput";

export function useSpeechPrefs() {
  const [readAloud, setReadAloud] = useState(() => readFlag("focusReadAloud"));
  const [voiceRemote, setVoiceRemote] = useState(() => readFlag("voiceRemote"));
  /** Only a phone with an on-device recognizer for the dictation language has
   * anything to choose. Android's Chrome has the API but no model, so `available`
   * existing is not enough: without the probe the menu offered a choice the
   * phone ignored, dictating with its speech service either way. */
  const [voiceLocalOffered, setVoiceLocalOffered] = useState(false);
  /** The language read-aloud and dictation use, and whether its picker is
   * open. Only the picker reads this state — the speaking and listening sites
   * ask `speechTag()` for the stored value at the moment they need it, so a
   * change reaches them without a re-render of anything. */
  const [speechLang, setSpeechLang] = useState<SpeechLang>(() => readSpeechLang());
  const [speechLangSheet, setSpeechLangSheet] = useState(false);
  useEffect(() => {
    const Recognition = speechRecognitionConstructor();
    if (!Recognition?.available || !onDeviceSpeechAsked(Recognition)) {
      setVoiceLocalOffered(false);
      return;
    }
    let live = true;
    Recognition.available({ langs: [speechTag()], processLocally: true, quality: "dictation" })
      .then((availability) => { if (live) setVoiceLocalOffered(availability !== "unavailable"); })
      .catch(() => { if (live) setVoiceLocalOffered(false); });
    return () => { live = false; };
  }, [speechLang]);
  return {
    readAloud, setReadAloud, voiceRemote, setVoiceRemote, voiceLocalOffered, speechLang, setSpeechLang,
    speechLangSheet, setSpeechLangSheet,
  };
}
