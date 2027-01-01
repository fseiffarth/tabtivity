import { Fragment, useState } from "react";
import { ConnLamp } from "../common/ConnLamp";
import { VoiceIndicator } from "./VoiceIndicator";
import { AppResourceDisplay } from "./AppResourceDisplay";
import { useSettingsStore } from "../../stores/settings";
import { useHeaderSlotsStore } from "../../stores/headerSlots";
import {
  HEADER_EXPANDED_KEY,
  headerGroupOf,
  headerItemKind,
  isHeaderPinned,
  orderedHeaderIds,
  useHeaderPinDefaults,
  type HeaderGroup,
  type HeaderItemId,
} from "../../lib/headerPins";
import { HeaderSlot } from "./HeaderSlot";
import { APP_ICONS } from "./appIcons";
import { summaryLamp, useHeaderStatusStore, type HeaderStatusKey, type HeaderStatusReport } from "../../stores/headerStatus";
import { useT } from "../../lib/i18n";
import { ChevronLeftIcon, ChevronRightIcon } from "../common/icons/Icon";

/**
 * One side of the status bar: its pinned icons, its folded ones and the chevron
 * that hides and shows those. Both ends are this same component — `status` is
 * the left one, `apps` the right one, mirrored so either chevron stands at its
 * side's inner end and unfolds towards the middle of the bar. Which icon stands
 * where is the user's choice (`HeaderSlot`: drag, or right-click); the built-in
 * places are the machine-state readouts on the left, the apps on the right.
 *
 * The chevron exists as soon as ONE present, unpinned item is folded on its
 * side. Open or shut PERSISTS per side (`HEADER_EXPANDED_KEY`).
 *
 * Collapsed, a side holding machine-state readouts shows one lamp beside its
 * chevron: the worst thing any of them is saying (`summaryLamp`), with every
 * line in the tooltip. Collapsed means ALL of the folded ones: a failing member
 * folds away like a healthy one. Popping members back out on
 * `attention`/`alert` reflowed the bar under the user; the lamp says it instead.
 *
 * The bar's own width has the last word: `narrow` (`headerWidthTier`, tier 3)
 * takes the readouts back to the lamp without touching the saved choice. Apps
 * the user pinned on that side stay: a lamp does not stand in for them.
 *
 * Two structural notes:
 *  - Folding is `display: none` on a wrapper, NOT unmounting. Every member stays
 *    mounted and keeps polling, because a folded widget still has to report the
 *    tone the summary lamp shows — a Machines indicator that stopped watching
 *    while hidden would leave the lamp green over a dead host. So folding
 *    is a width fix, not a polling fix. The one exception is the
 *    CPU/RAM/GPU readout, which never tones the lamp: folded, it stops its
 *    poll and samples once as the pointer reaches the toggle, whose tooltip
 *    is the only place its figures still appear.
 *  - A side is ONE keyed list, so pinning or folding an item moves its node
 *    instead of remounting it.
 */
export function StatusCluster({ side = "status", narrow = false }: { side?: HeaderGroup; narrow?: boolean } = {}) {
  const t = useT();
  const expandedKey = HEADER_EXPANDED_KEY[side];
  const expanded = useSettingsStore((s) => s.settings?.[expandedKey] ?? false);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const reports = useHeaderStatusStore((s) => s.reports);
  const pins = useSettingsStore((s) => s.settings?.header_pins);
  const pinDefaults = useHeaderPinDefaults();
  const order = useSettingsStore((s) => s.settings?.header_order);
  const present = useHeaderSlotsStore((s) => s.present);
  // A drag that reached this chevron shows its folded icons until it ends
  // (`HeaderSlot`); a drag needs the chevron as its way in even when nothing is
  // folded yet.
  const foldPeek = useHeaderSlotsStore((s) => s.foldPeek === side);
  const dragFoldable = useHeaderSlotsStore((s) => s.drag != null);
  const [resourcePeek, setResourcePeek] = useState(0);

  const left = side === "status";
  const ids = orderedHeaderIds(side, order);
  const pinned = ids.filter((id) => isHeaderPinned(pins, id, pinDefaults));
  const folded = ids.filter((id) => !isHeaderPinned(pins, id, pinDefaults));
  const slotIds = left ? [...pinned, ...folded] : [...folded, ...pinned];
  const foldAt = left ? pinned.length : folded.length;

  const own: Partial<Record<HeaderStatusKey, HeaderStatusReport>> = {};
  for (const [key, report] of Object.entries(reports) as [HeaderStatusKey, HeaderStatusReport][]) {
    if (ids.includes(key)) own[key] = report;
  }
  const lines = Object.values(own).map((r) => r.label);

  // An item whose feature is off (empty slot) is not counted, or the toggle
  // would unfold nothing.
  const foldable = folded.filter((id) => present[id]).length;
  const hasToggle = foldable >= 1 || dragFoldable || narrow;
  const collapsed = (!expanded || narrow) && !foldPeek && hasToggle;

  // A hairline wherever the kind changes between two pinned neighbours, so the
  // groups stay parted in whatever order the user dragged them.
  const kindStarts = new Set<HeaderItemId>();
  pinned
    .filter((id) => present[id] && !(narrow && headerGroupOf(id) === "status"))
    .forEach((id, i, shown) => {
      if (i > 0 && headerItemKind(shown[i - 1]) !== headerItemKind(id)) kindStarts.add(id);
    });

  const title = collapsed ? t("statusCluster.expandTitle") : t("statusCluster.collapseTitle");
  const toggle = hasToggle && (
    <button
      type="button"
      className="global-apps-menu-btn status-cluster-toggle"
      aria-expanded={!collapsed}
      aria-disabled={narrow || undefined}
      aria-label={title}
      title={collapsed ? [title, ...lines].join("\n") : title}
      onPointerEnter={collapsed ? () => setResourcePeek((n) => n + 1) : undefined}
      onClick={() => {
        if (!narrow) void updateSettings({ [expandedKey]: collapsed });
      }}
    >
      {collapsed && lines.length > 0 && <ConnLamp status={summaryLamp(own)} label={t("statusCluster.label")} />}
      {/* Points the way the icons move: towards the middle of the bar to open,
          back towards the window's edge to fold. */}
      <span className="status-cluster-chevron" aria-hidden>
        {collapsed === left ? <ChevronRightIcon /> : <ChevronLeftIcon />}
      </span>
    </button>
  );

  return (
    <div className="header-status-cluster" data-header-side={side}>
      {/* The live mic, outside the slots: never folded away while it is on. */}
      {left && <VoiceIndicator />}
      {!left && toggle}
      {slotIds.map((id, i) => (
        <Fragment key={id}>
          {/* Between the pinned icons and the folded ones, while those show. */}
          {i > 0 && i === foldAt && !collapsed && foldable > 0 && (
            <span className="header-fold-separator" aria-hidden="true" />
          )}
          {kindStarts.has(id) && <span className="statusbar-divider" aria-hidden="true" />}
          <HeaderSlot id={id} narrow={narrow}>
            {id === "resources" ? (
              <AppResourceDisplay
                folded={collapsed && (narrow || !isHeaderPinned(pins, id, pinDefaults))}
                peek={resourcePeek}
              />
            ) : (
              APP_ICONS[id]
            )}
          </HeaderSlot>
        </Fragment>
      ))}
      {left && toggle}
    </div>
  );
}
