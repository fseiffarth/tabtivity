import { describe, expect, it } from "vitest";
import { looksLikeDecisionPromptStripped } from "../../lib/agents/prompt/prompt";
import { readReaderLive } from "../../lib/agents/readerLive";
import type { ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

const W = 110;
const row = (text: string) => `│ ${text}`.padEnd(W - 1) + "│";
const RULE = `╭${"─".repeat(W - 2)}╮`;
const END = `╰${"─".repeat(W - 2)}╯`;

// Real GitHub Copilot CLI 1.0.129, the `Allow path access` approval under
// Assisted Permissions (scripts/verify-cli/copilot/assisted.sh) for a shell
// call touching two folders: 1.0.129 adds a fourth answer, listed after
// `No (Esc)`, that saves read and write access to the folders for future
// sessions in the repository (`/add-dir <dir> --save`, `/list-dirs`,
// `/remove-dir`), and a "Saving grants ..." paragraph above the question. A
// single-file path (`pathaccess.sh`) keeps the three answers.
const SAVE_FOLDERS = [
  "   Approval check",
  "     └ ! Confirmation required for shell path (/etc, hostname, +3 more)",
  "",
  RULE,
  row("Allow path access"),
  row("─".repeat(W - 4)),
  row("compound command touching paths outside the folder"),
  row(""),
  row("This action may read or write the following paths outside the paths currently allowed for this session."),
  row(""),
  row("/etc"),
  row("/usr/share"),
  row(""),
  row("Saving grants future sessions read and write file access to these folders and their descendants in this"),
  row("repository:"),
  row(""),
  row("/etc"),
  row("/usr/share"),
  row(""),
  row("Do you want to allow this?"),
  row(""),
  row("❯ 1. Yes"),
  row("  2. Yes, and remember these paths for this session"),
  row("  3. No (Esc)"),
  row("  4. Yes, always allow access to these folders in this repository"),
  row(""),
  row("↑/↓ navigate · ctrl+e explain · enter select · esc cancel"),
  END,
];

describe("Copilot 1.0.129 terminal contract", () => {
  it("reads the save-folders approval as a four-answer question", () => {
    const live = readReaderLive(plainBuffer(SAVE_FOLDERS), "Copilot", W);
    expect(live.question?.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and remember these paths for this session",
      "No (Esc)",
      "Yes, always allow access to these folders in this repository",
    ]);
    expect(live.question?.current).toBe(0);
    expect(live.ask).toEqual(["Do you want to allow this?"]);
  });

  it("lights the decision lamp for it", () => {
    expect(looksLikeDecisionPromptStripped(SAVE_FOLDERS.join("\n"))).toBe(true);
  });
});
