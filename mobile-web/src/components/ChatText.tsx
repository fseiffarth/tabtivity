import { memo, useMemo } from "react";
import { CodeMarkdown } from "./CodeCopy";
import type { LinkHandlers } from "./LinkSheet";
import { answerHtml, promptHtml } from "../terminal/answerMarkdown";
import { linkPathsInHtml } from "../../../src/lib/terminal/pathCandidates";

/** One answer of the stored session as formatted text (`answerHtml`: the
 * formatting only — nothing in it loads, and a link opens only through the
 * confirmation `links` puts up). Memoized on the text, so a poll that brings
 * a new turn does not re-render every answer above it. `paths`: the files of
 * the project among its words (`useNamedFiles`), which become links to them. */
export const AnswerText = memo(function AnswerText({ text, links, paths }: { text: string; links: LinkHandlers; paths?: ReadonlyMap<string, unknown> }) {
  const html = useMemo(() => (paths ? linkPathsInHtml(answerHtml(text), paths) : answerHtml(text)), [text, paths]);
  return <CodeMarkdown className="transcript-md" {...links} html={html} />;
});

/** A prompt of the stored session, formatted the same way (`promptHtml`:
 * an answer's formatting, its single line breaks kept). */
export const PromptText = memo(function PromptText({ text, links }: { text: string; links: LinkHandlers }) {
  const html = useMemo(() => promptHtml(text), [text]);
  return <CodeMarkdown className="transcript-md" {...links} html={html} />;
});
