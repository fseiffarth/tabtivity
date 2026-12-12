import { useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { CheckIcon, CopyIcon } from "../glyphs";
import { selectionReaches } from "../textSelection";

/**
 * Copy on a code block or a shell command: the whole of it, including what
 * the block's horizontal scroll hides. It sits in the block's own top bar,
 * outside the scrolling code, and a tap on it never reaches the bubble's
 * message menu. The desktop Reader's per-block Copy, on the phone.
 */
export function CopyCodeButton({ text }: {
  /** Read at the tap, so a block's text is taken as it is shown then. */
  text: () => string;
}) {
  const t = useT();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState("idle"), 1500);
    return () => window.clearTimeout(timer);
  }, [state]);
  const label = t(state === "copied" ? "mobile.focus.copied" : state === "failed" ? "mobile.focus.copyFailed" : "common.copy");
  return <button type="button" className="code-copy" data-state={state} aria-label={label} title={label}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={async (event) => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(text());
        setState("copied");
      } catch {
        setState("failed");
      }
    }}>
    {state === "copied" ? <CheckIcon size="1.05em" /> : <CopyIcon size="1.05em" />}
    {state === "failed" && <span role="alert">{label}</span>}
    {state === "idle" && isUntested("mobile.chat.copyCode") && <small>{t("mobile.focus.untested")}</small>}
  </button>;
}

/** `html` (an `answerHtml`/`promptHtml` result) with every `<pre>` in a
 * `.code-copy-block` for its Copy to sit in. The markup is the allowlist's
 * own output, where `<pre` is only ever a tag (an answer's own `<` is
 * escaped). */
export function withCodeBlocks(html: string): string {
  if (!html.includes("<pre")) return html;
  return html.replace(/<pre(\s[^>]*)?>/g, '<div class="code-copy-block md-code-block"><pre$1>').replace(/<\/pre>/g, "</pre></div>");
}

/**
 * Formatted chat text whose code blocks each carry a Copy
 * (`CopyCodeButton`). The buttons are portaled into the blocks, so the
 * markup itself stays the allowlisted string; the rest of `props` (a chat's
 * link handlers, a class) go on the container.
 *
 * New markup replaces every node of the old, and with them a selection made
 * in it. So an answer that grows, or whose paths become links, waits while
 * some of its words are selected and catches up once they are not.
 */
export function CodeMarkdown({ html, ...props }: { html: string } & Omit<HTMLAttributes<HTMLDivElement>, "dangerouslySetInnerHTML" | "children">) {
  const root = useRef<HTMLDivElement>(null);
  const latest = useMemo(() => withCodeBlocks(html), [html]);
  const [shown, setShown] = useState(latest);
  useLayoutEffect(() => {
    if (latest === shown) return;
    const catchUp = () => { if (!selectionReaches(root.current)) setShown(latest); };
    catchUp();
    document.addEventListener("selectionchange", catchUp);
    return () => document.removeEventListener("selectionchange", catchUp);
  }, [latest, shown]);
  const [blocks, setBlocks] = useState<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const found = Array.from(root.current?.querySelectorAll<HTMLElement>(".md-code-block") ?? []);
    setBlocks((current) => (current.length === 0 && found.length === 0 ? current : found));
  }, [shown]);
  return <>
    <div ref={root} {...props} dangerouslySetInnerHTML={{ __html: shown }} />
    {blocks.map((block, index) => createPortal(<CopyCodeButton text={() => codeOf(block)} />, block, String(index)))}
  </>;
}

/** The code a block holds, without the newline the renderer ends it on. */
function codeOf(block: HTMLElement): string {
  const code = block.querySelector("pre code") ?? block.querySelector("pre");
  return (code?.textContent ?? "").replace(/\n$/, "");
}
