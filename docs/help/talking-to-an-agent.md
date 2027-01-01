---
id: talking-to-an-agent
title: Talking to an agent (dictation, read-aloud, hands-free)
keywords: [voice, navigate, Tabby navigate, Tabby help, dictate, dictation, microphone, mic, speech, speech model, whisper, read aloud, read-aloud, speak, voice language, hands-free, handsfree, headset, stop word, go on, go tabby, los, chime, barge-in, talk, correct, correction, scratch that, replace, undo, Tabby plan, Tabby goal]
related: [agent-clis, mobile, keyboard, settings-and-appearance]
---

The agent pane's **Chat** view can be talked to: dictate a prompt, hear the
answer read aloud, and — as an experiment — go back and forth hands-free.
The phone's Focus view can do the same with the phone's own speech.

## Dictating in the Chat

The mic button beside **Send** (or **Ctrl+Shift+D**) starts dictation on this
computer's own speech engine: nothing you say leaves the machine. The first
time, it offers to install a speech model (Settings → Voice picks which one:
base, small or large) in a tab, one click. Your words appear in the text box
as you speak them, at the end of the draft, and are corrected as you go on
(a sentence you are still saying is rewritten until it is finished);
**Heard:** shows what it understood, and holds back words that may be a
spoken correction, a send or a stop word until they are settled. Each finished
sentence stays in the text box, where Ctrl+Z takes it back. Words you change by hand
while they are still provisional become yours and are not typed again.
End with **"go Tabby"** (German **"los"**) to send without
those words, or press Send.

### Correcting what you said

Start with **"Tabby"** to change the text box instead of adding to it. The
whole sentence must be one of these, or it is dictated as usual:

| Say | What it does |
|---|---|
| "Tabby, scratch that" (German "streich das") | removes the last thing you said; say it again for the one before |
| "Tabby, replace *login* by *sign-in*" ("ersetze … durch …") | swaps the last place those words stand |
| "Tabby, correction, *in the frontend*" ("Korrektur, …") | says the last thing again, differently |
| "Tabby, clear all" ("alles löschen") | empties the box; "scratch that" brings it back |
| "Tabby, plan" / "Tabby, goal" | starts the prompt with `/plan` or `/goal`, as the chips do |

The line over the box says what changed. Add "go Tabby" to send right after.
Once you have typed into the box, "scratch that" only takes back what you
say from then on. It works the same on the phone, in the voice language you
dictate in, and the English phrases work in every language.

Only one tab listens at a time: starting the mic in another tab stops it in
the first, and the red mic in the status bar shows which tab has it — a click
there stops it. A hidden tab's mic pauses until the tab is shown again.

Settings → Voice also sets the language you dictate in (the app's language
unless you pick another). **Speech language → Pick among my languages** lets
the speech model choose among 1 to 5 languages you tick under **Languages to
pick from**: it decides on the first longer sentence and keeps that language
until you stop, and the row over the box says **Heard as** the language
(click it to pick another). Read-aloud then uses the language the tab last
locked on. Changes apply from the next dictation.

A speech model takes 60 to 574 MB, a natural voice about 60 MB. **Remove**
beside an installed one (Settings → Voice) deletes it from this computer; you
can install it again at any time. Stop dictating first.

After a dictation that ended unfinished, the line over the box offers to
bring back the words you saw (**Restore words** or **Append words**), or
**Dismiss**.

## Read-aloud

The **Read aloud** chip under the conversation says when the agent starts
working ("Opus is working") and speaks each new answer with the system voice
once the agent's turn has ended. A turn that wrote more than three messages
is read by its last one. Code blocks are announced, not spelled out. It never
speaks over your dictation, and a tab you are not
looking at waits until you show it. The stop key (**Ctrl+Shift+Q**, Settings
→ Shortcuts) or any send stops the voice — never the agent. Settings → Voice
sets how fast it reads.

While you dictate, the row under the composer says what the speech model runs
on: **GPU** and the card's name, or **CPU**, with the reason in its tooltip.
The GPU is usually many times faster, and it is used by itself where it works.
Settings → Voice can turn it off; if the app ever stops while the GPU is working
on speech, dictation stays on the processor until you choose **Try the GPU
again** there.

Settings → Voice → **Natural voice** reads answers with a neural voice (Piper)
that runs on this computer, once it is installed for the read-aloud language;
otherwise the system voice reads. On Linux the system voice is speech-dispatcher;
if none answers, read-aloud says it is unavailable. On macOS and Windows it is
the system's own speech; if that does not start, the message names the setting
where a voice is added.

## Hands-free (experimental)

Turn on **Hands-free voice in the Chat** in Settings → Experimental, then the
**Hands-free** chip in the Chat. Start the mic once; from then on:

1. Talk. When you pause (Settings → Voice: the hands-free pause), a chime
   plays and **Sending…** shows for about a second and a half.
2. Say **"stop"** (or "stopp"), press the stop key or click the line in that
   moment, and the prompt stays in the box unsent. Otherwise it is sent.
   "go Tabby" still sends at once.
3. While the agent works, the mic stays on, but only what starts with
   **"Tabby"** counts: a chime and "Sent — say Tabby for your next prompt"
   say so. "Tabby, and add a test, go Tabby" queues a next prompt; "Tabby"
   alone waits for the prompt you say next; other talk is dropped. Once the
   turn is over and the answer has been read aloud (with read-aloud on), you
   dictate without "Tabby" again. A click on the mic or typing in the box
   ends the "Tabby" rule at once.
4. When the agent asks a question, it is read out with its numbered choices;
   say **"two"**, **"option two"** or **"die Zweite"** to pick one.

Without a headset the mic is muted while the voice speaks, so it never hears
itself; the stop key interrupts. With **Headset mode** on (Settings → Voice)
you are heard while it reads, and talking over the voice stops it.

Keyboard steering hides the Chat's box and its chips, but hands-free goes on
listening: a small mic on the steering badge says so.

## Moving by voice

With the mic on in a Chat of the main window, say **"Tabby navigate"** — it is
never typed — then where to go: **"project Alpha"** or **"box Papers"** (asked
back: answer yes or no), **"the waiting tab"**, **"the working tab"** or **"the
done tab"** (say it again for the next one, in the order the status keys walk
them; the Back key returns), a tab of this project by name or number ("tab
two"), or an agent ("Claude tab"). The window goes there and the mic follows
into that Chat: with Hands-free on it first reads your last prompt there and
the answer, then listens for "Tabby …"; without, you just go on dictating
there. Root tabs and Tabby's own chats are never a target. A tab that shows its
terminal instead of a Chat, or lives in a popout window, is named aloud and
the mic stays off there. **"stop"**, ten quiet seconds or a click on the mic
end navigation. **"Tabby help"** says what you can say, in navigation too.

## On the phone

The Focus view's mic dictates with the phone's speech (on the device where it
can), and the words show in its text box live, as on the desktop. Its menu holds **Read answers aloud**, the voice language and
**Hands-free**: the same pause, chime and "stop" window, then the answer is
read and the mic opens again. Ending with **"go Tabby"** sends and leaves the
mic open, so the next prompt can follow straight away; with Hands-free on,
the answer still waits until you stop talking, then the mic pauses while it
is read. Keep the screen on and the page open — a web page cannot hold the
microphone from a pocket. A tap on the line stops the voice or cancels a
send.

With Hands-free on, a spoken **"go Tabby"** also plays a chime and shows "Sent —
say Tabby for your next prompt": from then until the next send the open mic
dictates only what you start with **"Tabby"**; talk before it is dropped, and
a prompt you have already begun carries on without it.

Say **"Tabby navigate"** to move without touching the screen: say a project
("go to project Alpha" — the phone asks "Project Alpha?", answer yes or no),
**"the working tab"**, **"the done tab"** (only ones you have not opened yet) or
**"the waiting tab"** (they go across all projects; say it again for the next
one), or a tab of this project by name, number or agent. The phone says where
it is going, opens the tab, reads your last prompt there and the agent's
answer, then listens again: begin the next prompt with "Tabby". **"Stop"** or
**"cancel"**, ten quiet seconds, or a tap on the mic ends navigation; a
half-written prompt stays with its tab.
