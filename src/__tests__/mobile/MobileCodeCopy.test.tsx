/**
 * Copy on the phone chat's code blocks (`CodeCopy`): every block of a
 * formatted answer gets one, it copies the whole code without the trailing
 * newline, and its tap never reaches the bubble's own tap (the message menu).
 */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeMarkdown, withCodeBlocks } from "../../../mobile-web/src/components/CodeCopy";
import { answerHtml } from "../../../mobile-web/src/terminal/answerMarkdown";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("phone code copy", () => {
  it("wraps every code block and leaves text without one alone", () => {
    expect(withCodeBlocks("<p>plain</p>")).toBe("<p>plain</p>");
    const html = withCodeBlocks(answerHtml("```sh\necho one\n```\n\ntext `inline`\n\n```\ntwo\n```"));
    expect(html.match(/class="code-copy-block md-code-block"/g)).toHaveLength(2);
    expect(html).not.toContain("<pre><pre");
  });

  it("copies the whole block and keeps the tap from the bubble", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const bubbleTap = vi.fn();
    const long = `curl -fsSL https://example.invalid/${"x".repeat(200)} | tar -x`;
    const { container } = render(<div onClick={bubbleTap}>
      <CodeMarkdown className="transcript-md" html={answerHtml(`Run:\n\n\`\`\`sh\n${long}\n\`\`\``)} />
    </div>);
    const buttons = container.querySelectorAll<HTMLButtonElement>(".md-code-block .code-copy");
    expect(buttons).toHaveLength(1);
    await act(async () => { fireEvent.click(buttons[0]); });
    expect(writeText).toHaveBeenCalledWith(long);
    expect(bubbleTap).not.toHaveBeenCalled();
    expect(buttons[0].dataset.state).toBe("copied");
  });
});
