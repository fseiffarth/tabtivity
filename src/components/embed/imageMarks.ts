export type Point = { x: number; y: number };
export type Tool = "select" | "pen" | "highlight" | "rect" | "ellipse" | "line" | "arrow" | "number" | "text";
export type Mark = {
  tool: Exclude<Tool, "select">;
  color: string;
  width: number;
  points: Point[];
  label: string;
};

export function moveMark(mark: Mark, start: Point, end: Point): Mark {
  return { ...mark, points: mark.points.map(p => ({
    x: p.x + end.x - start.x, y: p.y + end.y - start.y,
  })) };
}

export function endpoint(tool: Tool, start: Point, end: Point, constrain: boolean): Point {
  if (!constrain) return end;
  const x = end.x - start.x, y = end.y - start.y;
  if (tool === "rect" || tool === "ellipse") {
    const size = Math.max(Math.abs(x), Math.abs(y));
    return { x: start.x + (x < 0 ? -size : size), y: start.y + (y < 0 ? -size : size) };
  }
  if (tool === "line" || tool === "arrow") {
    const angle = Math.round(Math.atan2(y, x) * 4 / Math.PI) * Math.PI / 4;
    const length = Math.hypot(x, y);
    return { x: start.x + length * Math.cos(angle), y: start.y + length * Math.sin(angle) };
  }
  return end;
}

const fontSize = (m: Mark) => Math.max(14, m.width * 6);
const radius = (m: Mark) => fontSize(m) * 0.85;

export function bounds(ctx: CanvasRenderingContext2D, m: Mark) {
  const { x, y } = m.points[0];
  let left = x, right = x, top = y, bottom = y;
  let pad = m.width / 2;
  for (const p of m.points) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  if (m.tool === "number") pad = radius(m);
  if (m.tool === "text") {
    ctx.font = `${fontSize(m)}px sans-serif`;
    right += ctx.measureText(m.label).width;
    bottom += fontSize(m) * 1.2;
  }
  return { left: left - pad, top: top - pad, width: right - left + pad * 2, height: bottom - top + pad * 2 };
}

export function paint(ctx: CanvasRenderingContext2D, m: Mark) {
  const { x, y } = m.points[0];
  const end = m.points[m.points.length - 1];
  const dx = end.x - x, dy = end.y - y;
  ctx.strokeStyle = ctx.fillStyle = m.color;
  ctx.lineWidth = m.width;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.beginPath();
  switch (m.tool) {
    case "text":
      ctx.font = `${fontSize(m)}px sans-serif`;
      ctx.fillText(m.label, x, y);
      return;
    case "number": {
      const r = radius(m);
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      const [red, green, blue] = [1, 3, 5].map(i => parseInt(m.color.slice(i, i + 2), 16));
      ctx.fillStyle = red * .299 + green * .587 + blue * .114 > 145 ? "#000" : "#fff";
      ctx.font = `bold ${r}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.label, x, y, r * 1.6);
      return;
    }
    case "highlight":
      ctx.globalAlpha = .35;
      ctx.fillRect(x, y, dx, dy);
      ctx.globalAlpha = 1;
      return;
    case "rect":
      ctx.rect(x, y, dx, dy);
      break;
    case "ellipse":
      ctx.ellipse(x + dx / 2, y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
      break;
    case "pen":
      ctx.moveTo(x, y);
      for (const p of m.points) ctx.lineTo(p.x, p.y);
      break;
    case "line":
    case "arrow":
      ctx.moveTo(x, y);
      ctx.lineTo(end.x, end.y);
      if (m.tool === "arrow") {
        const head = Math.min(Math.hypot(dx, dy) * .65, Math.max(12, m.width * 4));
        for (const sign of [-1, 1]) {
          const angle = Math.atan2(dy, dx) + sign * Math.PI / 6;
          ctx.moveTo(end.x, end.y);
          ctx.lineTo(end.x - head * Math.cos(angle), end.y - head * Math.sin(angle));
        }
      }
  }
  ctx.stroke();
}

// Prefer an outline over its interior so a frame doesn't trap the marks inside it.
export function hitTest(ctx: CanvasRenderingContext2D, marks: Mark[], p: Point, tolerance: number) {
  let interior = -1;
  for (let i = marks.length - 1; i >= 0; i--) {
    const m = marks[i];
    const b = bounds(ctx, m);
    if (m.tool === "text" || m.tool === "highlight") {
      if (p.x >= b.left && p.x <= b.left + b.width && p.y >= b.top && p.y <= b.top + b.height) return i;
      continue;
    }
    ctx.save();
    ctx.globalAlpha = 0;
    paint(ctx, m);
    ctx.lineWidth += tolerance * 2;
    const edge = ctx.isPointInStroke(p.x, p.y);
    const inside = ctx.isPointInPath(p.x, p.y);
    ctx.restore();
    if (edge || (inside && m.tool === "number")) return i;
    if (inside && interior < 0 && (m.tool === "rect" || m.tool === "ellipse")) interior = i;
  }
  return interior;
}
