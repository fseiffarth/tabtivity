//! The questions an agent put to the user, as entries: their bounds, the rows an
//! answer took, and the plain text beside them. Claude's and Codex's alike.

use super::*;

/// `questions` held to [`MAX_ASK_QUESTIONS`] questions of [`MAX_ASK_OPTIONS`]
/// rows and [`MAX_ASK_CHARS`] characters of text in all: what comes past is
/// dropped, the first question's first rows always kept.
pub(super) fn cap_questions(mut questions: Vec<AskedQuestion>) -> Vec<AskedQuestion> {
    questions.truncate(MAX_ASK_QUESTIONS);
    let mut used = 0usize;
    let mut kept = 0;
    for question in &mut questions {
        used += question.header.as_deref().map_or(0, |h| h.chars().count()) + question.question.chars().count();
        if kept > 0 && used > MAX_ASK_CHARS {
            break;
        }
        question.options.truncate(MAX_ASK_OPTIONS);
        let mut rows = 0;
        for option in &question.options {
            used += option.label.chars().count()
                + option.description.as_deref().map_or(0, |d| d.chars().count())
                + option.preview.as_deref().map_or(0, |p| p.chars().count());
            if used > MAX_ASK_CHARS {
                break;
            }
            rows += 1;
        }
        question.options.truncate(rows.max(usize::from(kept == 0 && !question.options.is_empty())));
        kept += 1;
    }
    questions.truncate(kept);
    questions
}

/// A question's text cleaned and cut at its bound; `None` when empty.
pub(super) fn bounded_line(raw: &str) -> Option<String> {
    Some(clean_text(raw)?.chars().take(MAX_QUESTION_CHARS).collect())
}

/// An option's preview cleaned (line breaks and tabs kept) and cut at
/// [`MAX_PREVIEW_LINES`] lines and [`MAX_PREVIEW_CHARS`] characters; `None`
/// when empty. Trailing blanks of each line go, its indentation stays.
pub(super) fn bounded_preview(raw: &str) -> Option<String> {
    let text = clean_text(raw)?;
    let lines: Vec<&str> = text.lines().take(MAX_PREVIEW_LINES).map(str::trim_end).collect();
    Some(lines.join("\n").chars().take(MAX_PREVIEW_CHARS).collect())
}

/// The entry for a question whose call has no result yet: the agent waits on
/// it on its own screen. `text` holds the questions alone; the entry is
/// marked `blocking` and is placed after every other.
pub(super) fn waiting_question_entry(questions: Vec<AskedQuestion>, at: Option<String>) -> Option<TranscriptEntry> {
    let text = questions.iter().map(|q| q.question.as_str()).collect::<Vec<_>>().join("\n\n");
    transcript_entry("answer", &text, at).map(|entry| TranscriptEntry { questions, blocking: true, ..entry })
}

/// The entry for questions whose call has its result: each answer read off
/// the result's `answers` (keyed by the question's text as asked) and the
/// rows it took marked. A call turned down has no answers, and its questions
/// none.
pub(super) fn question_entry(mut questions: Vec<AskedQuestion>, result: Option<&Value>, at: Option<String>) -> Option<TranscriptEntry> {
    let answers = result.and_then(|r| r.get("answers")).and_then(Value::as_object);
    for question in &mut questions {
        question.answer = answers
            .and_then(|a| a.iter().find(|(asked, _)| bounded_line(asked).as_deref() == Some(question.question.as_str())))
            .and_then(|(_, answer)| answer.as_str())
            .and_then(bounded_line);
        if let Some(answer) = &question.answer {
            for option in &mut question.options {
                option.chosen = *answer == option.label || answer.split(", ").any(|part| part == option.label);
            }
        }
    }
    transcript_entry("answer", &asked_text(&questions), at).map(|entry| TranscriptEntry { questions, ..entry })
}

/// Questions and their answers as plain text, an entry's `text`.
pub(super) fn asked_text(questions: &[AskedQuestion]) -> String {
    questions
        .iter()
        .map(|q| format!("{}\n→ {}", q.question, q.answer.as_deref().unwrap_or("—")))
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// One reply put on its question, the row it names marked.
pub(super) fn answer_async_question(entry: &mut TranscriptEntry, index: usize, answer: String) {
    let Some(question) = entry.questions.get_mut(index) else { return };
    for option in &mut question.options {
        option.chosen = option.label == answer;
    }
    question.answer = Some(answer);
    entry.text = asked_text(&entry.questions);
}
