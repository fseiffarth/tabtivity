// The screen behind conpty.py: the repo's xterm, headless. Not run directly.
//
//   node screen.mjs <cols> <rows>
//
// One JSON object per line. In: {write: base64}, {size: [cols, rows]},
// {frame: true (styled) | false | "whole" (with scrollback)}. Out: {input: text} (xterm's answers to the CLI's queries),
// {frame, history}. A styled frame is shaped like `tmux capture-pane -pe`.
import { Buffer } from "node:buffer";
import process from "node:process";
import { createInterface } from "node:readline";

// All xterm touches of a page before `open()`. jsdom took over 15 s to load on a busy machine.
const canvas = { getContext: () => null, style: {} };
Object.assign(globalThis, {
  window: globalThis, self: globalThis, document: { createElement: () => canvas, documentElement: canvas },
});
const { Terminal } = await import("@xterm/xterm/lib/xterm.mjs");

const term = new Terminal({
  cols: Number(process.argv[2]), rows: Number(process.argv[3]), allowProposedApi: true, scrollback: 5000,
});
const say = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
term.onData((input) => say({ input }));

function color(cell, base, isDefault, isRgb) {
  if (isDefault) return [];
  const value = base === 38 ? cell.getFgColor() : cell.getBgColor();
  if (isRgb) return [base, 2, value >> 16, (value >> 8) & 255, value & 255];
  if (value < 8) return [base - 8 + value];
  return value < 16 ? [base + 52 + value - 8] : [base, 5, value];
}

function style(cell) {
  const on = [
    [cell.isBold(), 1], [cell.isDim(), 2], [cell.isItalic(), 3], [cell.isUnderline(), 4],
    [cell.isBlink(), 5], [cell.isInverse(), 7], [cell.isInvisible(), 8], [cell.isStrikethrough(), 9],
  ].filter(([set]) => set).map(([, code]) => code);
  return [
    ...on,
    ...color(cell, 38, cell.isFgDefault(), cell.isFgRGB()),
    ...color(cell, 48, cell.isBgDefault(), cell.isBgRGB()),
  ].join(";");
}

function frame(styled) {
  const buffer = term.buffer.active;
  const rows = [];
  for (let y = styled === "whole" ? 0 : buffer.baseY; y < buffer.baseY + term.rows; y += 1) {
    const line = buffer.getLine(y);
    if (styled !== true) {
      rows.push(line?.translateToString(true, 0, term.cols) ?? ""); // a narrowed line keeps its old cells
      continue;
    }
    let text = "";
    let last = "";
    let end = 0; // where trailing unstyled blanks start
    for (let x = 0; line && x < term.cols; x += 1) {
      const cell = line.getCell(x);
      if (cell.getWidth() === 0) continue;
      const now = style(cell);
      if (now !== last) text += now ? `\x1b[0;${now}m` : "\x1b[0m";
      last = now;
      text += cell.getChars() || " ";
      if (now || (cell.getChars() && cell.getChars() !== " ")) end = text.length;
    }
    rows.push(text.slice(0, end) + (last || end < text.length ? "\x1b[0m" : ""));
  }
  return `${rows.join("\n")}\n`;
}

for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.write) term.write(Buffer.from(msg.write, "base64"));
  else if (msg.size) term.write("", () => term.resize(...msg.size));
  else if ("frame" in msg) term.write("", () => say({ frame: frame(msg.frame), history: term.buffer.active.baseY }));
}
