import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
import { workBlocks } from "../../../mobile-web/src/terminal/workSteps";
import { ReaderEventRail } from "../../components/terminal/ReaderEventRail";
import { readerEvents, sentPaths } from "../../components/terminal/readerEvents";
import { NAMES } from "../../lib/brand";

afterEach(cleanup);

const entry = { path: "/project/main.ts", name: "main.ts", extension: ".ts", is_dir: false, size: 12, mime: null };
const url = "https://example.org/help";
function source(entries: TranscriptEntry[]) {
  const turns = transcriptTurns(entries);
  return { turns, blocks: workBlocks(turns), inbox: null, projectDir: "/project", tabDir: "/project", links: new Map([["main.ts", entry]]) };
}

describe("Chat event markers", () => {
  it("keeps repeated mentions in different messages and anchors intermediate answers and completed edits to their folded card", () => {
    const data = source([
      { kind: "prompt", text: "main.ts main.ts nope.ts" },
      { kind: "step", role: "write", text: "new.ts", step: { created: true } },
      { kind: "answer", text: url },
      { kind: "step", role: "edit", text: "main.ts" },
      { kind: "step", role: "edit", text: "failed.ts", error: true },
      { kind: "step", role: "edit", text: "pending.ts", running: true },
      { kind: "answer", text: "See main.ts" },
    ]);
    const events = readerEvents(data);
    expect(events.size).toBe(3);
    expect(events.get(data.turns[0].key)).toMatchObject([
      { kind: "prompt", label: "main.ts main.ts nope.ts" }, { kind: "mentioned", file: entry },
    ]);
    expect(events.get(data.blocks[0].key)).toMatchObject([
      { kind: "created", diff: "new.ts" }, { kind: "link", url }, { kind: "changed", diff: "main.ts" },
    ]);
    expect(events.get(data.turns[data.turns.length - 1].key)).toMatchObject([{ kind: "mentioned", file: entry }]);
  });

  it("uses resolved files for shell edits and handles multiple sends, quoted names and stdin without treating a failed send or --clear as a file", () => {
    const command = `cd docs && ${NAMES.sendCli} --desktop 'a b.pdf' a.png`;
    const shell = (text: string, exit = 0): TranscriptEntry => ({ kind: "step", role: "bash", text, step: { command: text, exit } });
    const data = source([
      shell("echo ok > main.ts"), shell(command), shell(`${NAMES.sendCli} -n report.pdf`),
      shell(`${NAMES.sendCli} --clear`), shell(`${NAMES.sendCli} bad.pdf`, 1),
    ]);
    expect([...sentPaths([{ command }], "/project")]).toEqual(["/project/docs/a b.pdf", "/project/docs/a.png"]);
    data.links.set(entry.path, entry);
    expect(readerEvents(data).get(data.blocks[0].key)).toMatchObject([
      { kind: "changed", file: entry }, { kind: "sent", label: "a b.pdf" }, { kind: "sent", label: "a.png" }, { kind: "sent", label: "report.pdf" },
    ]);
  });

  it("recognises the agent's outbox and the prompt's inbox without duplicating an attachment as a mention", () => {
    const inbox = NAMES.inboxDir + "/a.png";
    const outbox = NAMES.outboxDir + "/b.pdf";
    const data = source([{ kind: "prompt", text: "@" + inbox }, { kind: "answer", text: outbox }]);
    for (const path of [inbox, outbox]) data.links.set(path, { ...entry, path: "/project/" + path });
    const files = new Map([["a.png", { name: "a.png", kind: "image/png", size: 42, modified: 0 }]]);
    const events = readerEvents({ ...data, inbox: { files, source: { picture: () => null, openable: () => true }, open: vi.fn(), settle: vi.fn() } });
    expect([...events.values()]).toMatchObject([[{ kind: "prompt" }, { kind: "attached", label: "a.png" }], [{ kind: "sent" }]]);
  });

  it("marks every prompt, also one that names nothing, by its own words, and no command that only sets the session up", () => {
    const data = source([
      { kind: "prompt", text: `make it\n\nblue @${NAMES.inboxDir}/a.png` }, { kind: "answer", text: "Done." },
      { kind: "prompt", text: "/effort high" }, { kind: "prompt", text: "/compact" },
    ]);
    expect([...readerEvents(data).values()]).toMatchObject([
      [{ kind: "prompt", label: "make it blue" }], [{ kind: "prompt", label: "/compact" }],
    ]);
  });

  it("scales to the full transcript, groups nearby hits, jumps to the correct message and uses the existing open actions", () => {
    const data = source([
      { kind: "prompt", text: "main.ts" }, { kind: "step", role: "edit", text: "main.ts" }, { kind: "answer", text: url },
    ]);
    const list = document.createElement("div");
    list.innerHTML = '<div><div data-event-turn></div><div data-work-block></div><div data-event-turn></div></div>';
    Object.defineProperties(list, { clientHeight: { value: 500 }, scrollHeight: { value: 5000 }, scrollTop: { value: 1000 } });
    const [prompt, work, answer] = list.querySelectorAll<HTMLElement>("div > div > div");
    prompt.dataset.eventTurn = data.turns[0].key;
    work.dataset.workBlock = data.blocks[0].key;
    answer.dataset.eventTurn = data.turns[2].key;
    [prompt, work, answer].forEach((el, i) => {
      el.getBoundingClientRect = () => ({ top: [-500, 1980, 2040][i], height: 40 }) as DOMRect;
      el.scrollIntoView = vi.fn();
    });
    const onFile = vi.fn(), onDiff = vi.fn(), onLink = vi.fn();
    const props = { ...data, listRef: { current: list }, onFile, onDiff, onLink, use24h: true };
    const { rerender } = render(<ReaderEventRail {...props} />);
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[1].style.top).toBe("300px");
    expect(buttons[0].title).toBe("Prompt · main.ts\nMentioned · main.ts");
    fireEvent.click(buttons[1]);
    expect(onLink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(url));
    expect(answer.scrollIntoView).toHaveBeenCalled();
    expect(work.scrollIntoView).not.toHaveBeenCalled();
    fireEvent.click(buttons[1]);
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    expect(onDiff).toHaveBeenCalledWith("main.ts");
    fireEvent.click(buttons[1]);
    fireEvent.click(screen.getByRole("button", { name: "Open " + url }));
    expect(onLink).toHaveBeenCalledWith(url);
    fireEvent.click(buttons[0]);
    fireEvent.click(screen.getByRole("button", { name: "Open main.ts" }));
    expect(onFile).toHaveBeenCalledWith(entry);
    fireEvent.click(buttons[0]);
    rerender(<ReaderEventRail {...props} {...source([])} />);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByText("Chat events")).toBeNull();
  });
});
