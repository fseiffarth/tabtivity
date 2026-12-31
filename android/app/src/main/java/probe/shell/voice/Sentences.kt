package probe.shell.voice

const val GERMAN = "de-DE"
const val ENGLISH = "en-US"

private val german = listOf(
    "Öffne die zweite Datei und zeig mir die Änderungen.",
    "Ja, mach weiter.",
    "Wie viele Tests sind heute Nacht fehlgeschlagen?",
    "Warte kurz … nein, lies mir die letzte Antwort noch einmal vor.",
    "Der Fehler steckt in der Funktion, die das Datum liest.",
    "Stopp.",
    "Schreib eine kurze Zusammenfassung mit drei Punkten.",
    "Leg für morgen um halb neun eine Erinnerung an.",
)

private val english = listOf(
    "Open the second file and show me the changes.",
    "Yes, go on.",
    "How many tests failed last night?",
    "Wait a moment … no, read me the last answer again.",
    "The bug is in the function that reads the date.",
    "Stop.",
    "Write a short summary with three points.",
    "Set a reminder for half past eight tomorrow.",
)

fun languageName(tag: String) = if (tag == GERMAN) "German" else "English"

fun sentence(language: String, number: Int): String {
    val list = if (language == GERMAN) german else english
    return list[(number - 1) % list.size]
}

/** Spoken before an utterance when nobody can see the screen. */
fun spokenPrompt(language: String, number: Int, of: Int): String =
    if (language == GERMAN) "Nummer $number von $of. Sag jetzt einen kurzen Satz." else "Number $number of $of. Say a short sentence now."

fun spokenEnd(language: String): String =
    if (language == GERMAN) "Fertig. Du kannst den Bildschirm einschalten." else "Finished. You can turn the screen on."
