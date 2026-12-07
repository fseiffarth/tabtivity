/**
 * A message typed with the marks (`mobile-web/src/markupInstruction.ts`): it
 * rides the Submit's `instruction`, which the desktop bounds to 2000
 * characters and refuses control characters in other than \n and \t.
 */
import { describe, expect, it } from "vitest";

import {
  cleanMarkupMessage, DEFAULT_MARKUP_APPLY_INSTRUCTION, DEFAULT_MARKUP_INSTRUCTION, defaultMarkupInstruction, MARKUP_MESSAGE_LEAD,
  markupMessageRoom, MAX_MARKUP_INSTRUCTION, MAX_MARKUP_MESSAGE, withMarkupMessage,
} from "../../../mobile-web/src/markupInstruction";

const longest = Math.max(DEFAULT_MARKUP_INSTRUCTION.length, DEFAULT_MARKUP_APPLY_INSTRUCTION.length);
/** What the desktop's `validate` refuses. */
const accepted = (text: string) => [...text].length <= MAX_MARKUP_INSTRUCTION && ![...text].some((c) => /\p{Cc}/u.test(c) && c !== "\n" && c !== "\t");

describe("the message's room", () => {
  it("lets lead-in, message and the longest default fit the desktop's bound", () => {
    expect(MAX_MARKUP_MESSAGE).toBeGreaterThan(1000);
    expect([...MARKUP_MESSAGE_LEAD].length + 2 + MAX_MARKUP_MESSAGE + longest).toBeLessThanOrEqual(MAX_MARKUP_INSTRUCTION);
    for (const direct of [true, false]) expect(markupMessageRoom(null, direct)).toBe(MAX_MARKUP_MESSAGE);
  });

  it("shrinks for a long custom instruction and never to less than nothing", () => {
    const long = "x".repeat(1900);
    expect(markupMessageRoom(long, true)).toBe(MAX_MARKUP_INSTRUCTION - [...MARKUP_MESSAGE_LEAD].length - 2 - 1900);
    expect(markupMessageRoom("x".repeat(2000), true)).toBe(0);
    expect(markupMessageRoom("short", false)).toBe(MAX_MARKUP_MESSAGE);
  });
});

describe("cleanMarkupMessage", () => {
  it("trims, drops control characters but keeps line breaks and tabs, and cuts to the room", () => {
    expect(cleanMarkupMessage("  hello\u0000 wor\u0007ld\u001b  ")).toBe("hello world");
    expect(cleanMarkupMessage("a\nb\tc")).toBe("a\nb\tc");
    expect(cleanMarkupMessage("   \n  ")).toBe("");
    expect(cleanMarkupMessage("abcdef", 3)).toBe("abc");
    expect(cleanMarkupMessage("abc   def", 6)).toBe("abc");
    expect(cleanMarkupMessage("abc", 0)).toBe("");
    expect([...cleanMarkupMessage("é".repeat(MAX_MARKUP_MESSAGE + 50))]).toHaveLength(MAX_MARKUP_MESSAGE);
    expect(cleanMarkupMessage("emoji 😀".repeat(400)).length).toBeGreaterThan(0);
  });
});

describe("withMarkupMessage", () => {
  it("gives the instruction back untouched for a blank message", () => {
    expect(withMarkupMessage(null, true, "")).toBeNull();
    expect(withMarkupMessage(null, false, "  \n ")).toBeNull();
    expect(withMarkupMessage("Do it.", true, "\u0000 ")).toBe("Do it.");
    expect(withMarkupMessage("  keep me  ", true, "")).toBe("  keep me  ");
  });

  it("puts the lead-in and message ahead of the instruction that would have applied", () => {
    expect(withMarkupMessage(null, true, " Look at page 3 first. ")).toBe(`${MARKUP_MESSAGE_LEAD}\nLook at page 3 first.\n${DEFAULT_MARKUP_APPLY_INSTRUCTION}`);
    expect(withMarkupMessage(null, false, "hi")).toBe(`${MARKUP_MESSAGE_LEAD}\nhi\n${defaultMarkupInstruction(false)}`);
    expect(withMarkupMessage("Do it.", true, "Careful\nwith the tables")).toBe(`${MARKUP_MESSAGE_LEAD}\nCareful\nwith the tables\nDo it.`);
    expect(MARKUP_MESSAGE_LEAD).toBe("About these marks, from me:");
  });

  it("is always something the desktop takes, and cuts the message, never the instruction", () => {
    for (const direct of [true, false]) {
      const out = withMarkupMessage(null, direct, "m".repeat(5000))!;
      expect(accepted(out)).toBe(true);
      expect(out.endsWith(defaultMarkupInstruction(direct))).toBe(true);
    }
    const custom = "c".repeat(1950);
    const out = withMarkupMessage(custom, true, "n".repeat(500) + "\u0000")!;
    expect(accepted(out)).toBe(true);
    expect(out.endsWith(`\n${custom}`)).toBe(true);
    expect([...out]).toHaveLength(MAX_MARKUP_INSTRUCTION);
    // No room at all: the message is dropped, the instruction is as it was.
    expect(withMarkupMessage("c".repeat(2000), true, "hello")).toBe("c".repeat(2000));
  });
});
