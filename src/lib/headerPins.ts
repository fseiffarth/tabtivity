import { MOBILE_HOST_KEY } from "./brand";
import { useSettingsStore } from "../stores/settings";
import type { Settings } from "../types";

/**
 * Where each status-bar icon stands: on which side, in what order, and whether
 * it stays in the bar or folds behind its side's chevron.
 *
 * Every item a user may place has an id. By default the global apps and menus
 * (✉ 🗓 ☑ Tabby, the cockpit, 📥, Agents, 🧠 ? ⚙) and the VPN and Machines menus
 * are pinned — the seven that open a view of the console window (mail, calendar,
 * to-do, Tabby, agents, models, machines) among them; the other
 * machine-state readouts (alerts, connection, battery, Mobile, CPU/RAM/GPU)
 * fold. `Settings.header_pins` holds only the user's overrides — `true` pins an
 * item, `false` folds it — so an id the user never touched follows this table
 * and a default changed here reaches everyone who did not choose.
 *
 * The one moving default is the phone icon (`headerPinDefaults`).
 *
 * The settings gear folds like any other icon: behind the chevron it is still
 * one click away, and Settings also opens from keyboard steering.
 */
export const HEADER_ITEM_IDS = [
  "mail",
  "calendar",
  "todo",
  "assistant",
  "cockpit",
  "inbox",
  "agents",
  "models",
  "help",
  "settings",
  "alerts",
  "conn",
  "battery",
  "mobile",
  "vpn",
  "machines",
  "resources",
  "devBuild",
] as const;

export type HeaderItemId = (typeof HEADER_ITEM_IDS)[number];

const PINNED_BY_DEFAULT: ReadonlySet<HeaderItemId> = new Set([
  "mail",
  "calendar",
  "todo",
  "assistant",
  "cockpit",
  "inbox",
  "agents",
  "models",
  "help",
  "settings",
  "vpn",
  "machines",
]);

/** The table above plus the phone icon, while it is the way into Mobile. */
const PINNED_WITH_MOBILE_NUDGE: ReadonlySet<HeaderItemId> = new Set([...PINNED_BY_DEFAULT, "mobile"]);

/**
 * The defaults in force. Folded, the dimmed phone icon is the door to Mobile
 * that nobody finds, so until Mobile is switched on — or its setup guide has
 * been opened once (`mobile_setup_seen`) — it stays in the bar. Settings not
 * loaded yet count as no nudge: an enabled Mobile must not flash in and out.
 */
export function headerPinDefaults(settings: Settings | null | undefined): ReadonlySet<HeaderItemId> {
  const nudge = settings != null && !settings[MOBILE_HOST_KEY]?.enabled && !settings.mobile_setup_seen;
  return nudge ? PINNED_WITH_MOBILE_NUDGE : PINNED_BY_DEFAULT;
}

/** `headerPinDefaults` for the current settings. */
export function useHeaderPinDefaults(): ReadonlySet<HeaderItemId> {
  return useSettingsStore((s) => headerPinDefaults(s.settings));
}

export type HeaderPins = Record<string, boolean>;

/** Is `id` shown in the bar even while the chevron is collapsed? */
export function isHeaderPinned(
  pins: HeaderPins | undefined,
  id: HeaderItemId,
  defaults: ReadonlySet<HeaderItemId> = PINNED_BY_DEFAULT,
): boolean {
  return pins?.[id] ?? defaults.has(id);
}

/** The overrides after flipping `id`. A flip back to the default drops the
 *  entry, so the saved map never holds a value the table already says. */
export function toggleHeaderPin(
  pins: HeaderPins | undefined,
  id: HeaderItemId,
  defaults: ReadonlySet<HeaderItemId> = PINNED_BY_DEFAULT,
): HeaderPins {
  const next: HeaderPins = { ...pins };
  const pinned = !isHeaderPinned(pins, id, defaults);
  if (pinned === defaults.has(id)) delete next[id];
  else next[id] = pinned;
  return next;
}

/** The status bar's two sides: `status` is the left one, `apps` the right one
 *  (the names are what `header_order` stores). Any item may stand on either;
 *  the group listed here is its built-in side, and a drag or the right-click
 *  menu moves it to the other. Each side has its own chevron. */
export const HEADER_GROUPS = {
  // Your data, then the agents (Tabby last among them), then the app itself:
  // the status bar parts the three with hairlines (`headerItemKind`).
  apps: ["mail", "calendar", "todo", "cockpit", "inbox", "agents", "models", "assistant", "help", "settings"],
  status: ["alerts", "conn", "battery", "mobile", "vpn", "machines", "resources", "devBuild"],
} as const satisfies Record<string, readonly HeaderItemId[]>;

export type HeaderGroup = keyof typeof HEADER_GROUPS;

/** The setting that keeps each side's folded icons shown. */
export const HEADER_EXPANDED_KEY = {
  status: "header_status_expanded",
  apps: "header_apps_expanded",
} as const satisfies Record<HeaderGroup, keyof Settings>;

const DATA_APPS: ReadonlySet<HeaderItemId> = new Set(["mail", "calendar", "todo"]);
const AGENT_APPS: ReadonlySet<HeaderItemId> = new Set(["cockpit", "inbox", "agents", "models", "assistant"]);

/** The three kinds of icon the bar parts with hairlines: your own data, the
 *  agents, and the machine and the app itself. */
export function headerItemKind(id: HeaderItemId): "data" | "agents" | "system" {
  return DATA_APPS.has(id) ? "data" : AGENT_APPS.has(id) ? "agents" : "system";
}

/** Plain status readouts — no menu, no click, only a tooltip. */
const HEADER_READOUT_IDS: ReadonlySet<HeaderItemId> = new Set(["conn", "battery"]);

export function isHeaderReadout(id: HeaderItemId): boolean {
  return HEADER_READOUT_IDS.has(id);
}

/** The group an item belongs to until the user drags it across. */
export function headerGroupOf(id: HeaderItemId): HeaderGroup {
  return (Object.keys(HEADER_GROUPS) as HeaderGroup[]).find((g) =>
    (HEADER_GROUPS[g] as readonly HeaderItemId[]).includes(id),
  )!;
}

interface Placed {
  id: HeaderItemId;
  group: HeaderGroup;
}

/** `Settings.header_order` entries are an id (placed in its built-in group) or
 *  `<group>:<id>` (placed in the other one). Unknown and repeated ids drop. */
function parseOrder(order: readonly string[] | undefined): Placed[] {
  const seen = new Set<string>();
  const out: Placed[] = [];
  for (const raw of order ?? []) {
    const m = /^(apps|status):(.+)$/.exec(raw);
    const id = (m ? m[2] : raw) as HeaderItemId;
    if (!(HEADER_ITEM_IDS as readonly string[]).includes(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, group: m ? (m[1] as HeaderGroup) : headerGroupOf(id) });
  }
  return out;
}

function encodePlaced({ id, group }: Placed): string {
  return group === headerGroupOf(id) ? id : `${group}:${id}`;
}

/** The group `id` is drawn in under the saved order. */
export function placedGroupOf(id: HeaderItemId, order: readonly string[] | undefined): HeaderGroup {
  return parseOrder(order).find((p) => p.id === id)?.group ?? headerGroupOf(id);
}

/** `group`'s ids in the user's saved order. `order` (`Settings.header_order`)
 *  lists ids the user has placed; an id it does not name (a newer build's item)
 *  follows the placed ones in its built-in position. */
export function orderedHeaderIds(group: HeaderGroup, order: readonly string[] | undefined): HeaderItemId[] {
  const parsed = parseOrder(order);
  const named = new Set(parsed.map((p) => p.id));
  const ids: readonly HeaderItemId[] = HEADER_GROUPS[group];
  return [
    ...parsed.filter((p) => p.group === group).map((p) => p.id),
    ...ids.filter((id) => !named.has(id)),
  ];
}

/** The saved order after moving `id` into `group`, in front of `beforeId`
 *  (`null`, or one not in that group → the end of it). Other groups' entries are
 *  kept as they were. */
export function moveHeaderItem(
  order: readonly string[] | undefined,
  id: HeaderItemId,
  beforeId: HeaderItemId | null,
  group: HeaderGroup = placedGroupOf(id, order),
): string[] {
  const ids = orderedHeaderIds(group, order).filter((x) => x !== id);
  const at = beforeId === null ? ids.length : ids.indexOf(beforeId);
  ids.splice(at < 0 ? ids.length : at, 0, id);
  const kept = parseOrder(order).filter((p) => p.group !== group && p.id !== id);
  return [...kept.map(encodePlaced), ...ids.map((x) => encodePlaced({ id: x, group }))];
}

/** The saved order with everything that belongs to `group` — built in or dragged
 *  into it — dropped (back to the built-in order). */
export function resetHeaderGroup(order: readonly string[] | undefined, group: HeaderGroup): string[] {
  return parseOrder(order)
    .filter((p) => p.group !== group && headerGroupOf(p.id) !== group)
    .map(encodePlaced);
}

/** The overrides after pinning (`true`) or folding (`false`) `id`; unchanged
 *  when it is already so. */
export function setHeaderPin(
  pins: HeaderPins | undefined,
  id: HeaderItemId,
  pinned: boolean,
  defaults: ReadonlySet<HeaderItemId> = PINNED_BY_DEFAULT,
): HeaderPins {
  return isHeaderPinned(pins, id, defaults) === pinned ? { ...pins } : toggleHeaderPin(pins, id, defaults);
}

/**
 * How far a bar folds itself at a width, in px of the bar. The bottom status
 * bar (`StatusBar`, `.app-statusbar`): only tier 0 writes words beside the
 * glyphs (VPN, CPU/RAM, the next event), tier 2 turns the badges into dots and
 * drops the chip's branch, tier 3 collapses the status cluster and the clock. The top bar (`HeaderBar`)
 * reads its own tier only for the box-pill budget (`boxPillBudget`).
 * Automatic and never stored; the user's pins stay what they are. Read off the
 * bar's real width by a ResizeObserver, because the window is what resizes and
 * a media query answers for the screen's zoom.
 */
export function headerWidthTier(width: number): HeaderWidthTier {
  // The words (CPU/RAM figures above all) need the room of a wide screen
  // beside the project chip.
  if (width >= 1600) return 0;
  if (width >= 1100) return 1;
  if (width >= 900) return 2;
  return 3;
}

/** A {@link headerWidthTier} result. */
export type HeaderWidthTier = 0 | 1 | 2 | 3;

/**
 * How many box pills stand on the project strip's leading row at a width tier:
 * 6 at tiers 0-1 (as before), 3 at tier 2, 1 at tier 3 — the selected box, and
 * only it, so with no box selected the row holds no pill there and the fold pill
 * (`▣▾ N`) is the whole of it. The boxes past the budget stay one click away in
 * the fold pill's list.
 */
export function boxPillBudget(tier: HeaderWidthTier): number {
  return tier >= 3 ? 1 : tier === 2 ? 3 : 6;
}
