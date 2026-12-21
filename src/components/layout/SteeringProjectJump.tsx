import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { wrapStep } from "../../lib/wrapStep";
import { DialogShell } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { BoxSwatch } from "../common/icons/Icon";
import { BoxStatusBars } from "../projects/BoxScopeChip";
import { ScopeSetStatusBars } from "../projects/PillStatusBars";
import { useT } from "../../lib/i18n";
import { PROJECT_JUMP_EVENT, type ProjectJumpDetail } from "../../lib/projects/projectJumpEvent";
import { jumpStartRows, projectSearchRows, rowSwitches, searchPaths, searchRowId, searchRowName, type SearchRow } from "../../lib/projects/projectSearchRows";
import { recentProjectIds, trackProjectRecency } from "../../lib/projects/projectRecency";
import { boxColor } from "../../lib/theme/boxColor";
import { BOX_SCOPE_PREFIX, useBoxesStore } from "../../stores/boxes";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { leaveSliceOnLanding, useKeyboardSteeringStore, type SteeringBaseLevel } from "../../stores/keyboardSteering";
import { useProjectsStore } from "../../stores/projects";
import { allGroups, useTabsStore } from "../../stores/tabs";

/** Up to this many results sit on the ring, each on a digit key. */
export const RING_SLOTS = 10;

/** The digit that picks ring slot `index`: keyboard order, 1–9 then 0. */
export const ringDigit = (index: number) => String((index + 1) % RING_SLOTS);

/** The ring slot a digit key picks, or null for any other key. */
function slotOfDigit(key: string): number | null {
  if (!/^[0-9]$/u.test(key)) return null;
  const digit = Number(key);
  return digit === 0 ? RING_SLOTS - 1 : digit - 1;
}

/** The wheel's track radius, in percent of the (square) wheel box. */
const TRACK_RADIUS = 35.7;

/** Where slot `index` of `count` sits: evenly round the wheel's track, the
 *  first at twelve o'clock, clockwise. Percentages of the wheel box, plus the
 *  angle's sine and cosine, which the stylesheet uses to push the name out
 *  past the ring and anchor it on its outer side. */
function ringSpot(index: number, count: number): CSSProperties {
  const angle = (2 * Math.PI * index) / count;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  return {
    left: `${50 + TRACK_RADIUS * sin}%`,
    top: `${50 - TRACK_RADIUS * cos}%`,
    "--jump-sin": sin.toFixed(4),
    "--jump-cos": cos.toFixed(4),
  } as CSSProperties;
}

/**
 * Steering's project jump (the jump key, `/` by default): a search field in
 * the middle of the window. Before a letter is typed the wheel holds the open
 * and recently used projects (`jumpStartRows`; recency from
 * `projectRecency`, tracked from mount). While a query leaves at most ten results they
 * sit on a wheel round the field (a drawn track and hub, each a round digit
 * badge with its name outside the track, a spoke to the highlighted one),
 * each with a digit (1–9, then 0) that opens it
 * at once; more than that, they are a list under the field. ↑/↓ move the
 * highlight, Enter opens it: an open project is switched to, an inactive one
 * activated, a box sliced. A digit with no slot behind it types into the field,
 * so a name with digits stays searchable once its slot numbers run out.
 * Beside each name, on the ring and in the list, the project pill's status
 * strip says which of its tabs are working, waiting or done.
 *
 * A pick that switched lands steering on the new project's tabs; Escape, or
 * picking the current project, returns to the level the key was pressed on.
 * Mounted once in `AppShell`, opened by `PROJECT_JUMP_EVENT`; a modal
 * (`DialogShell`), so steering's key handler stands aside while it is up.
 */
export function SteeringProjectJump() {
  const [level, setLevel] = useState<SteeringBaseLevel | null>(null);

  useEffect(() => trackProjectRecency(), []);

  useEffect(() => {
    const onJump = (event: Event) => {
      const detail = (event as CustomEvent<ProjectJumpDetail>).detail;
      if (detail.handled) return;
      detail.handled = true;
      setLevel(detail.level);
    };
    window.addEventListener(PROJECT_JUMP_EVENT, onJump);
    return () => window.removeEventListener(PROJECT_JUMP_EVENT, onJump);
  }, []);

  if (!level) return null;
  const close = (switched: boolean, landed?: Promise<unknown>) => {
    setLevel(null);
    useKeyboardSteeringStore.getState().enter(switched ? "tabs" : level);
    // The subwindow is picked once the switch has swapped the tabs in, as
    // `landOnTabs` does for the project level's own switches.
    if (switched) void landed?.then(focusFirstGroup, () => {});
  };
  return <JumpBox onClose={close} />;
}

/** The subwindow a switch lands on: the first one, when the scope has none
 *  focused. The rule `focusSomeGroup` in `useSteering` applies. */
function focusFirstGroup() {
  const tabs = useTabsStore.getState();
  const first = allGroups(tabs.layout)[0]?.id;
  if (!tabs.focusedGroupId && first) tabs.focusGroup(first);
}

/** A result's tabs at work, waiting or done: the project pill's own status
 *  strip, inert (the slot or row is the button), laid out beside the name. A
 *  box stands for its own scope and its members', as its chip does; the
 *  "All projects" row has none. */
function RowStatus({ row }: { row: SearchRow }) {
  if (row.kind === "box") return <BoxStatusBars box={row.box} interactive={false} className="inline" />;
  if (row.kind !== "project") return null;
  return <ProjectStatus id={row.project.id} />;
}

function ProjectStatus({ id }: { id: string }) {
  const scopes = useMemo(() => [id], [id]);
  return <ScopeSetStatusBars scopes={scopes} interactive={false} className="inline" />;
}

function JumpBox({ onClose }: { onClose: (switched: boolean, landed?: Promise<unknown>) => void }) {
  const t = useT();
  const projects = useProjectsStore((s) => s.projects);
  const boxes = useBoxesStore((s) => s.boxes);
  const activeId = useProjectsStore((s) => s.activeId);
  const sliceBoxId = useBoxSliceStore((s) => s.sliceBoxId);
  /** Read once per opening: the order the ring starts from. */
  const [recentIds] = useState(recentProjectIds);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const allProjectsLabel = t("projectSearch.allProjects");
  const sliced = sliceBoxId !== null && boxes.some((b) => b.id === sliceBoxId);

  const results = useMemo(
    () =>
      query.trim()
        ? projectSearchRows({ projects, boxes, query, sliced, allProjectsLabel })
        : jumpStartRows({ projects, recentIds, activeId, limit: RING_SLOTS }),
    [projects, boxes, query, sliced, allProjectsLabel, recentIds, activeId],
  );
  const ring = results.length > 0 && results.length <= RING_SLOTS;
  const current = results.length ? Math.min(selected, results.length - 1) : -1;

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-result-index="${current}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [current, ring]);

  const pick = (row: SearchRow) => {
    // Inside a box's own tab the "current" project is only the one the box
    // was entered from: it is not on screen, and picking it must bring it up
    // (as the strip's search does).
    const inBox = useTabsStore.getState().scope.startsWith(BOX_SCOPE_PREFIX);
    const switched = rowSwitches(row) || (row.kind === "project" && inBox);
    let landed: Promise<unknown> | undefined;
    if (row.kind === "all") landed = useBoxSliceStore.getState().leaveBox();
    else if (row.kind === "tag") useBoxSliceStore.getState().setSliceTag(row.tag);
    else if (row.kind === "box") landed = useBoxSliceStore.getState().selectBox(row.box.id);
    else if (switched) {
      // A project outside the box the strip shows leaves the box, rather
      // than joining its strip as a guest.
      leaveSliceOnLanding(row.project.id);
      landed = useProjectsStore.getState().setActive(row.project.id);
    }
    onClose(switched, landed);
  };

  const optionId = (index: number) => `${listId}-${index}`;
  const rowName = (row: SearchRow) => searchRowName(row, allProjectsLabel);
  const optionProps = (index: number) =>
    ({
      id: optionId(index),
      type: "button",
      role: "option",
      tabIndex: -1,
      "aria-selected": index === current,
      "data-result-index": index,
      onMouseEnter: () => setSelected(index),
      onClick: () => pick(results[index]),
    }) as const;

  const field = (
    <input
      className="file-paste-name steering-jump-input"
      type="search"
      role="combobox"
      autoFocus
      aria-label={t("projectSearch.label")}
      aria-autocomplete="list"
      aria-expanded={results.length > 0}
      aria-controls={listId}
      aria-activedescendant={current >= 0 ? optionId(current) : undefined}
      placeholder={t("projectSearch.jumpPlaceholder")}
      value={query}
      onChange={(e) => {
        setQuery(e.target.value);
        setSelected(0);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
        const slot = ring ? slotOfDigit(e.key) : null;
        if (slot !== null && results[slot]) {
          e.preventDefault();
          pick(results[slot]);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const step = e.key === "ArrowDown" ? 1 : -1;
          if (results.length) setSelected(wrapStep(current, step, results.length));
        } else if (e.key === "Enter") {
          e.preventDefault();
          if (current >= 0) pick(results[current]);
        }
      }}
    />
  );

  return (
    <DialogShell className="steering-jump-dialog" onDismiss={() => onClose(false)}>
      <h2 className="steering-prompt-head">
        <span className="steering-prompt-title">{t("steering.jumpProject.label")}</span>
        <UntestedTag id="steering.jumpRing" />
      </h2>
      {/* One tree for both shapes, the field first in it: a switch between
          ring and list must not remount the field and drop its caret. */}
      <div className={ring ? "steering-jump-stage is-ring" : "steering-jump-stage"}>
        <div className="steering-jump-center">{field}</div>
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={t("projectSearch.resultsLabel")}
          className={ring ? "steering-jump-ring" : results.length ? "steering-prompt-list steering-jump-list" : "steering-jump-ring"}
        >
          {ring && current >= 0 && (
            <span
              className="steering-jump-spoke"
              aria-hidden="true"
              style={{ transform: `rotate(${(360 * current) / results.length}deg)` }}
            />
          )}
          {ring
            ? results.map((row, index) => (
                <button
                  key={searchRowId(row)}
                  {...optionProps(index)}
                  className={index === current ? "steering-jump-slot on" : "steering-jump-slot"}
                  style={ringSpot(index, results.length)}
                  data-inactive={row.kind === "project" && row.project.status === "inactive" ? "" : undefined}
                >
                  <kbd>{ringDigit(index)}</kbd>
                  <span className="steering-jump-slot-name" title={rowName(row)}>
                    {row.kind === "box" && <BoxSwatch className="project-search-box-swatch" color={boxColor(row.box)} />}
                    <span className="steering-jump-slot-text">{rowName(row)}</span>
                    <RowStatus row={row} />
                  </span>
                </button>
              ))
            : results.map((row, index) => {
                const where = row.kind === "project" ? searchPaths(row.project)[0] : undefined;
                return (
                  <button key={searchRowId(row)} {...optionProps(index)} className="terminal-reader-option">
                    <span className="terminal-reader-option-label">
                      <span className="steering-jump-row-name">
                        {row.kind === "box" && <BoxSwatch className="project-search-box-swatch" color={boxColor(row.box)} />}
                        {rowName(row)}
                        {row.kind === "project" && row.project.status !== "inactive" && (
                          <span className="project-search-path-label">{t("projectSearch.openTag")}</span>
                        )}
                        <RowStatus row={row} />
                      </span>
                      {where && <small title={where.path}>{where.path}</small>}
                    </span>
                  </button>
                );
              })}
        </div>
        {results.length === 0 && <small className="steering-prompt-note">{t("projectSearch.noProjects")}</small>}
      </div>
      <div className="file-delete-actions">
        <span className="steering-prompt-hint">
          {/* Kept in place, only hidden, off the ring: the hint row must not
              reflow (and the dialog resize) as the results cross ten. */}
          <span aria-hidden={!ring || undefined} style={ring ? undefined : { visibility: "hidden" }}>
            <kbd>1–0</kbd> {t("steering.jump.hintDigit")}
          </span>
          <span><kbd>↑ ↓</kbd> {t("steering.jump.hintMove")}</span>
          <span><kbd>{t("steering.prompt.keyEnter")}</kbd> {t("steering.jump.hintOpen")}</span>
          <span><kbd>{t("steering.prompt.keyEsc")}</kbd> {t("steering.prompt.hintBack")}</span>
        </span>
      </div>
    </DialogShell>
  );
}
