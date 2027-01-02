/**
 * The phone's interface choice (`mobile-web/src/uiStyle.ts`), the mirror of
 * its theme choice: it follows the desktop's `ui_style` from `/status` until
 * the phone picks its own, Calm motion is the phone's own switch, and a
 * Classic phone's root carries neither attribute.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyPhoneUiStyle,
  noteDesktopUiStyle,
  phoneLanternCalm,
  readDesktopUiStyle,
  readPhoneUiStyle,
  resolvePhoneUiStyle,
  setLanternCalm,
  setPhoneUiStyle,
} from "../../../mobile-web/src/uiStyle";

const root = () => document.documentElement;

beforeEach(() => {
  localStorage.clear();
  root().removeAttribute("data-ui");
  root().removeAttribute("data-calm");
});
afterEach(() => localStorage.clear());

describe("phone interface choice", () => {
  it("follows the desktop until the phone picks its own", () => {
    expect(readPhoneUiStyle()).toBe("desktop");
    applyPhoneUiStyle();
    expect(root().hasAttribute("data-ui")).toBe(false);
    noteDesktopUiStyle("lantern");
    expect(root().getAttribute("data-ui")).toBe("lantern");
    setPhoneUiStyle("classic");
    expect(root().hasAttribute("data-ui")).toBe(false);
    noteDesktopUiStyle("classic");
    setPhoneUiStyle("lantern");
    expect(root().getAttribute("data-ui")).toBe("lantern");
    setPhoneUiStyle("desktop");
    expect(root().hasAttribute("data-ui")).toBe(false);
  });

  it("ignores what an older or confused host reports", () => {
    noteDesktopUiStyle(undefined);
    noteDesktopUiStyle("<b>lantern</b>");
    noteDesktopUiStyle(1);
    expect(readDesktopUiStyle()).toBe("classic");
  });

  it("resolves Same as desktop to the desktop's interface", () => {
    expect(resolvePhoneUiStyle("desktop", "lantern")).toBe("lantern");
    expect(resolvePhoneUiStyle("classic", "lantern")).toBe("classic");
    expect(resolvePhoneUiStyle("lantern", "classic")).toBe("lantern");
  });

  it("marks calm only under Lantern, and keeps the switch on the phone", () => {
    setLanternCalm(true);
    expect(root().hasAttribute("data-calm")).toBe(false);
    expect(phoneLanternCalm()).toBe(true);
    setPhoneUiStyle("lantern");
    expect(root().getAttribute("data-calm")).toBe("on");
    setLanternCalm(false);
    expect(root().hasAttribute("data-calm")).toBe(false);
  });
});
