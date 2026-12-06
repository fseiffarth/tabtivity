/**
 * The one lantern (`components/lantern/LanternLamp.tsx`) and the Lantern
 * stylesheets' contract: the lamp draws its look as data attributes the CSS
 * reads, stays importable by the phone (no store / i18n / Tauri import), and
 * every Lantern rule is scoped under `[data-ui="lantern"]` so Classic is
 * untouched. The real cascade is checked live; this reads the rules.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";
import { createRef } from "react";
import { LanternLamp } from "../../components/lantern/LanternLamp";
import { lanternLook, SHELL_CLI } from "../../lib/lantern";

afterEach(cleanup);

const read = (path: string): string => (readFileSync(path, "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "");

describe("LanternLamp", () => {
  it("draws a working lamp as data the stylesheet reads, named by the caller", () => {
    render(<LanternLamp look={lanternLook("working", "claude")} size={32} label="Claude, ch4 figures, working" />);
    const lamp = screen.getByRole("img", { name: "Claude, ch4 figures, working" });
    expect(lamp.dataset).toMatchObject({ size: "32", kind: "working", ring: "dotted", shape: "round", core: "round", moving: "" });
    expect(lamp.querySelector(".ln-lamp-halo")).not.toBeNull();
    expect(lamp.querySelector(".ln-lamp-ring circle")).not.toBeNull();
    expect(lamp.querySelector(".ln-lamp-monogram")?.textContent).toBe("C");
    expect(lamp.querySelector(".ln-lamp-mark")).toBeNull();
    expect(lamp.querySelector(".ln-lamp-ring")?.getAttribute("stroke-width")).toBe("2");
  });

  it("carries the flame for an asking agent and a square for a shell", () => {
    const { container } = render(
      <>
        <LanternLamp look={lanternLook("question", "codex")} label="asking" />
        <LanternLamp look={lanternLook("shell-busy", SHELL_CLI)} size={56} label="shell" />
      </>,
    );
    const [asking, shell] = [...container.querySelectorAll<HTMLElement>(".ln-lamp")];
    expect(asking.querySelector(".ln-lamp-mark")?.getAttribute("data-mark")).toBe("flame");
    expect(asking.querySelector(".ln-lamp-ring")?.getAttribute("stroke-width")).toBe("1.5");
    expect(shell.dataset.shape).toBe("square");
    expect(shell.querySelector(".ln-lamp-ring rect")).not.toBeNull();
  });

  it("is a button when it acts, and hands its element to a ref (for flights)", () => {
    const onClick = vi.fn();
    const ref = createRef<HTMLElement>();
    render(<LanternLamp ref={ref} look={lanternLook("done", "claude")} label="Claude, done" onClick={onClick} still />);
    const button = screen.getByRole("button", { name: "Claude, done" });
    expect(ref.current).toBe(button);
    expect(button.dataset.still).toBe("");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("imports nothing the phone cannot bundle", () => {
    for (const file of ["src/components/lantern/LanternLamp.tsx", "src/lib/lantern/look.ts", "src/lib/lantern/tide.ts", "src/lib/lantern/threads.ts", "src/lib/lantern/index.ts"]) {
      const imports = [...(readFileSync(file, "utf8") as string).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      for (const source of imports) {
        expect(source, `${file} imports ${source}`).not.toMatch(/stores\/|lib\/i18n|@tauri-apps|^\.\.\/i18n/);
      }
    }
  });
});

describe("the Lantern stylesheets", () => {
  const FILES = ["src/styles/lantern-tokens.css", "src/styles/lantern.css", "src/styles/lantern-lamp.css", "src/styles/lantern-chrome.css", "mobile-web/src/lantern.css"];

  /** Every selector of every style rule (not @keyframes steps). */
  function selectors(css: string): string[] {
    const flat = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "").replace(/@media[^{]+\{/g, "");
    return [...flat.matchAll(/([^{}]+)\{[^{}]*\}/g)]
      .map((m) => m[1].trim())
      .filter(Boolean)
      .flatMap((list) => list.split(/,(?![^(]*\))/).map((s) => s.trim()));
  }

  it.each(FILES)("%s scopes every rule under [data-ui=\"lantern\"]", (file) => {
    const all = selectors(read(file));
    expect(all.length).toBeGreaterThan(0);
    for (const selector of all) {
      expect(selector, file).toMatch(/^(html)?:root\[data-ui="lantern"\]/);
    }
  });

  it("is imported last on the desktop, after every theme block", () => {
    const imports = [...(readFileSync("src/styles/index.css", "utf8") as string).matchAll(/@import "\.\/(.+?)";/g)].map((m) => m[1]);
    expect(imports.slice(-4)).toEqual(["lantern-tokens.css", "lantern.css", "lantern-lamp.css", "lantern-chrome.css"]);
  });

  it("stops every lamp loop under calm, the CPU path, Energy Saver, reduced motion and still", () => {
    const css = read("src/styles/lantern-lamp.css");
    const loops = [...css.matchAll(/animation:\s*(ln-lamp-[a-z]+)/g)].map((m) => m[1]);
    expect(new Set(loops)).toEqual(new Set(["ln-lamp-orbit", "ln-lamp-breath"]));
    expect(css).toMatch(/:is\(\[data-calm\], \[data-software-paint\], \[data-energy-saver="on"\]\) \.ln-lamp\[data-moving\] :is\(\.ln-lamp-ring, \.ln-lamp-halo\)/);
    expect(css).toMatch(/\.ln-lamp\[data-moving\]\[data-still\] :is\(\.ln-lamp-ring, \.ln-lamp-halo\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\[data-ui="lantern"\] \.ln-lamp\[data-moving\]\[data-kind\] :is\(\.ln-lamp-ring, \.ln-lamp-halo\)\s*\{\s*animation: none;/);
    // Only transform and opacity move: no keyframe touches anything else.
    for (const frames of css.matchAll(/@keyframes [a-z-]+\s*\{([\s\S]*?\})\s*\}/g)) {
      const props = [...frames[1].matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
      for (const prop of props) expect(["transform", "opacity"]).toContain(prop);
    }
  });

  it("keeps literal colours out of the phone's map, where the colour rewrite would loop them", () => {
    const css = read("mobile-web/src/lantern.css");
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(css).not.toMatch(/@import/);
  });
});
