import { forwardRef, type ReactNode } from "react";
import { LanternLamp, type LanternLampSize } from "../../../../src/components/lantern/LanternLamp";
import { TabLampGlyph } from "../../../../src/components/lantern/TabLampGlyph";
import type { LanternLook } from "../../../../src/lib/lantern";
import type { TranslationKey } from "../../../../src/lib/i18n";
import type { TabRow } from "../../api";
import { tabGlyphKind } from "./phoneLantern";

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** A tab's lamp, named the way a reader hears it: "Claude, ch4 figures,
 *  asking" (concept §5.1). */
export function lampLabel(t: Translate, tab: Pick<TabRow, "label" | "agent_label" | "agent_model" | "local_model" | "kind">, look: LanternLook): string {
  const agent = tab.kind === "shell" ? t("mobile.focus.shellSession") : tab.local_model ? tab.agent_model ?? tab.agent_label ?? "" : tab.agent_label ?? "";
  return t("lantern.phone.lampLabel", { agent, label: tab.label, state: t(look.stateKey) }).replace(/^, /, "");
}

/** The symbol in a phone tab lamp's core, as on the desktop's lamps: a
 *  sparkle for an agent, a chip for a local model, a prompt for a shell — not
 *  the CLI's letter; the lamp's label still names the CLI. */
export function TabRowGlyph({ tab }: { tab: Pick<TabRow, "kind" | "local_model"> }) {
  return <TabLampGlyph kind={tabGlyphKind(tab)} />;
}

/**
 * A lamp the thumb can hit: the lamp itself is drawn at its size (20 on a
 * Quay card, 32 in a mooring and the chat header) inside a button of at
 * least 44 × 44 that carries the name. The lamp is decoration inside it.
 * `caption` sits under the lamp (a mooring's tab label); `glyph` is drawn in
 * its core (`TabRowGlyph`).
 */
export const LampButton = forwardRef<HTMLButtonElement, {
  look: LanternLook;
  size: LanternLampSize;
  label: string;
  /** The tab's symbol in the core (`TabRowGlyph`). */
  glyph: ReactNode;
  onClick: () => void;
  caption?: ReactNode;
  className?: string;
  /** The tab this lamp stands for, so Surfacing can find it (`QuayDeck`). */
  tabId?: string;
  /** Hold the lamp's loops (a lamp mid-flight). */
  still?: boolean;
}>(function LampButton({ look, size, label, glyph, onClick, caption, className, tabId, still }, ref) {
  return <button
    ref={ref}
    type="button"
    className={className ? `ln-lamp-hit ${className}` : "ln-lamp-hit"}
    aria-label={label}
    aria-haspopup="dialog"
    title={label}
    data-ln-tab={tabId}
    onClick={onClick}
  >
    <LanternLamp look={look} size={size} glyph={glyph} label={label} aria-hidden="true" still={still} />
    {caption !== undefined && <span className="ln-lamp-caption" aria-hidden="true">{caption}</span>}
  </button>;
});
