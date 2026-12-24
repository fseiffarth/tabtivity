import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { wrapStep } from "../../lib/wrapStep";
import type { ProjectBox, ProjectEntry } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import { useUiStyle } from "../../hooks/useUiStyle";
import { BoxSwatch, SearchIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { memberNames, projectSearchRows, searchPaths, searchRowId, searchRowName, type SearchRow } from "../../lib/projects/projectSearchRows";
import { boxColor } from "../../lib/theme/boxColor";
import { categoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { useTabsStore } from "../../stores/tabs";

/** The heading a result belongs under (Lantern). "All projects" has none. */
function rowGroup(row: SearchRow | undefined): TranslationKey | null {
  switch (row?.kind) {
    case "project":
      return row.project.status !== "inactive" ? "projectSearch.groupOpen" : "projectSearch.groupClosed";
    case "tag":
      return "projectSearch.groupTags";
    case "box":
      return "projectSearch.groupBoxes";
    default:
      return null;
  }
}

/** How many member names a box row spells out before it trails off. */
const MEMBER_NAMES_SHOWN = 4;

/**
 * The project / box search box and its results popover. Owns its own
 * query state and click-outside dismissal; activation is delegated to the
 * parent via `onActivateProject` / `onOpenBox`.
 *
 * Focusing the box lists the boxes with no query needed, and while a box is
 * sliced "All projects" leads (the way out of the slice). A query matches a box
 * by its name or a member's name; a project row wears its boxes' swatches.
 * Steering's jump key has its own box, `SteeringProjectJump`, over the same
 * rows (`projectSearchRows`).
 *
 * At rest it is one icon button on the bar (the strip's pills get the width a
 * standing field took); a click opens the field at the top of the results
 * popover, focused, and a pick, Escape or a press elsewhere closes it again.
 */
export function ProjectSearch({
  projects,
  boxes,
  onActivateProject,
  onOpenBox,
}: {
  projects: ProjectEntry[];
  boxes: ProjectBox[];
  onActivateProject: (projectId: string) => void;
  onOpenBox: (boxId: string) => void;
}) {
  const t = useT();
  const lantern = useUiStyle() === "lantern";
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  /** The field has focus (or was clicked): the empty-query list is open. */
  const [focused, setFocused] = useState(false);
  /** The field is out (the icon was clicked). */
  const [open, setOpen] = useState(false);
  const sliceBoxId = useBoxSliceStore((s) => s.sliceBoxId);
  const leaveBox = useBoxSliceStore((s) => s.leaveBox);
  const listId = useId();
  const searchRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  /** A project's boxes, in box order: the swatches its row wears. */
  const boxesOfProject = useMemo(() => {
    const out = new Map<string, ProjectBox[]>();
    for (const box of [...boxes].sort((a, b) => a.position - b.position)) {
      for (const id of box.member_ids) out.set(id, [...(out.get(id) ?? []), box]);
    }
    return out;
  }, [boxes]);
  const allProjectsLabel = t("projectSearch.allProjects");
  const sliced = sliceBoxId !== null && boxes.some((b) => b.id === sliceBoxId);

  const results = useMemo<SearchRow[]>(
    () => projectSearchRows({ projects, boxes, query, sliced, allProjectsLabel }),
    [projects, boxes, query, sliced, allProjectsLabel],
  );
  const typed = !!query.trim();
  const expanded = typed || (focused && results.length > 0);
  const optionId = (row: SearchRow) => `${listId}-${searchRowId(row)}`;
  const selectedRow = results[selected];
  const selectedName = selectedRow ? searchRowName(selectedRow, allProjectsLabel) : undefined;

  // A narrowed query can remove the currently highlighted row. Keep the
  // selection valid so Enter always picks a visible result.
  useEffect(() => {
    setSelected((index) => (results.length === 0 ? 0 : Math.min(index, results.length - 1)));
  }, [results]);

  useEffect(() => {
    const row = resultsRef.current?.querySelector<HTMLElement>(`[data-result-index="${selected}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [results, selected]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!searchRef.current?.contains(event.target as Node)) {
        setQuery("");
        setSelected(0);
        setFocused(false);
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, []);

  const close = () => {
    setQuery("");
    setSelected(0);
    setFocused(false);
    setOpen(false);
  };

  const activateSearchResult = (row: SearchRow) => {
    close();
    if (row.kind === "all") {
      void leaveBox();
    } else if (row.kind === "tag") {
      useBoxSliceStore.getState().setSliceTag(row.tag);
    } else if (row.kind === "box") {
      onOpenBox(row.box.id);
    } else if (row.project.status !== "current" || useTabsStore.getState().scope.startsWith("box:")) {
      // Inside a box the "current" project is only the one the box was entered
      // from: it is not on screen, and picking it must bring it up.
      onActivateProject(row.project.id);
    }
  };

  return (
    <div
      className={`project-search-wrap${open ? " is-open" : ""}`}
      ref={searchRef}
      onClick={(e) => e.stopPropagation()}
      // Tab (or any focus move) to another control closes the field.
      // A blur with no target (a click on blank space) is the pointer handler's.
      onBlur={(e) => {
        if (e.relatedTarget instanceof Node && !searchRef.current?.contains(e.relatedTarget)) close();
      }}
    >
      <button
        type="button"
        className="project-search-btn"
        aria-label={t("projectSearch.label")}
        title={t("projectSearch.label")}
        aria-expanded={open}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <SearchIcon />
      </button>
      {open && (
        <div className="project-search-popover" ref={resultsRef}>
          <input
            ref={inputRef}
            className="project-search-entry"
            type="search"
            role="combobox"
            aria-label={t("projectSearch.label")}
            aria-autocomplete="list"
            aria-expanded={expanded}
            aria-controls={expanded ? listId : undefined}
            aria-activedescendant={expanded && selectedRow ? optionId(selectedRow) : undefined}
            placeholder={t("projectSearch.placeholder")}
            // Opened by the icon: the caret goes straight into the field.
            autoFocus
            value={query}
            onFocus={() => setFocused(true)}
            // A pick leaves focus in the field; a click on it opens the list again.
            onClick={() => setFocused(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelected((index) => (results.length === 0 ? 0 : (index + 1) % results.length));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelected((index) =>
                  results.length === 0 ? 0 : wrapStep(index, -1, results.length),
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                const row = results[selected];
                if (row) activateSearchResult(row);
              } else if (e.key === "Escape") {
                e.preventDefault();
                close();
              }
            }}
          />
          {expanded && (
            <>
              <div className="menu-scroll-region" id={listId} role="listbox" aria-label={t("projectSearch.resultsLabel")}>
                {results.length === 0 ? (
                  <div className="project-search-empty">{t("projectSearch.noProjects")}</div>
                ) : (
                  results.map((row, index) => {
                    const optionProps = {
                      id: optionId(row),
                      role: "option",
                      "aria-selected": index === selected,
                      "data-result-index": index,
                      onMouseEnter: () => setSelected(index),
                    } as const;
                    // With nothing typed the boxes sit under a heading of their own.
                    // Lantern heads every run of one kind, typed or not.
                    const group = rowGroup(row);
                    const heading =
                      lantern ? (
                        group && group !== rowGroup(results[index - 1]) ? (
                          <div className="project-search-group" role="presentation">
                            {t(group)} {group === "projectSearch.groupBoxes" && <UntestedTag id="projectSearch.boxes" />}
                          </div>
                        ) : null
                      ) : !typed && row.kind === "box" && results[index - 1]?.kind !== "box" ? (
                        <div className="project-search-group" role="presentation">
                          {t("projectSearch.groupBoxes")} <UntestedTag id="projectSearch.boxes" />
                        </div>
                      ) : null;
                    if (row.kind === "all") {
                      return (
                        <button
                          key="all"
                          {...optionProps}
                          className={`project-search-row is-all${index === selected ? " is-selected" : ""}`}
                          onClick={() => activateSearchResult(row)}
                        >
                          <span className="project-search-name">{allProjectsLabel}</span>
                          <small>{t("projectSearch.allProjectsHint")}</small>
                        </button>
                      );
                    }
                    if (row.kind === "box") {
                      const names = memberNames(row.box, projectById);
                      const count = t(
                        row.box.member_ids.length === 1 ? "projectSearch.boxMemberOne" : "projectSearch.boxMemberMany",
                        { count: row.box.member_ids.length },
                      );
                      const shown = names.slice(0, MEMBER_NAMES_SHOWN).join(", ") + (names.length > MEMBER_NAMES_SHOWN ? ", …" : "");
                      return (
                        <Fragment key={`box:${row.box.id}`}>
                          {heading}
                          <button
                            {...optionProps}
                            className={`project-search-row is-box${index === selected ? " is-selected" : ""}`}
                            onClick={() => activateSearchResult(row)}
                          >
                            <span className="project-search-box-title">
                              <BoxSwatch className="project-search-box-swatch" color={boxColor(row.box)} /> {row.box.name}
                            </span>
                            <small title={names.join(", ")}>{shown ? `${count}: ${shown}` : count}</small>
                          </button>
                        </Fragment>
                      );
                    }
                    if (row.kind === "tag") {
                      return (
                        <Fragment key={`tag:${row.tag.toLowerCase()}`}>
                        {heading}
                        <button
                          {...optionProps}
                          className={`project-search-row is-tag${index === selected ? " is-selected" : ""}`}
                          onClick={() => activateSearchResult(row)}
                        >
                          <span className="project-search-box-title">
                            <span className="project-search-tag-dot" style={{ background: categoryColor(row.tag) }} />
                            #{row.tag}
                            <UntestedTag id="tags.search" />
                          </span>
                          <small>
                            {t(row.count === 1 ? "projectSearch.tagCountOne" : "projectSearch.tagCountMany", {
                              count: row.count,
                            })}
                          </small>
                        </button>
                        </Fragment>
                      );
                    }
                    const memberOf = boxesOfProject.get(row.project.id) ?? [];
                    const tags = projectCategories(row.project);
                    return (
                      <Fragment key={row.project.id}>
                      {heading}
                      <button
                        {...optionProps}
                        className={`project-search-row${index === selected ? " is-selected" : ""}`}
                        onClick={() => activateSearchResult(row)}
                      >
                        <span className="project-search-name">
                          {row.project.name}
                          {row.project.status !== "inactive" && (
                            <span className="project-search-path-label">{t("projectSearch.openTag")}</span>
                          )}
                          {memberOf.length > 0 && (
                            <span className="project-search-boxes" title={memberOf.map((b) => b.name).join(", ")}>
                              {memberOf.map((b) => (
                                <BoxSwatch key={b.id} className="project-search-box-swatch" color={boxColor(b)} />
                              ))}
                            </span>
                          )}
                          {tags.length > 0 && (
                            <span className="project-search-tags" title={t("pill.categoriesLabel", { list: tags.join(", ") })}>
                              {tags.map((tag) => (
                                <span key={tag.toLowerCase()} className="project-search-tag">
                                  <span className="project-search-tag-dot" style={{ background: categoryColor(tag) }} />
                                  {tag}
                                </span>
                              ))}
                            </span>
                          )}
                        </span>
                        {searchPaths(row.project).map((loc) => (
                          <small key={loc.label ?? "dir"} title={loc.path}>
                            {loc.label && (
                              <span className="project-search-path-label">{loc.label}</span>
                            )}
                            <span className="project-search-path">{loc.path}</span>
                          </small>
                        ))}
                      </button>
                      </Fragment>
                    );
                  })
                )}
              </div>
              <span className="project-search-status" role="status" aria-live="polite">
                {selectedName ? t("projectSearch.selectedResult", { name: selectedName }) : t("projectSearch.noProjects")}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
