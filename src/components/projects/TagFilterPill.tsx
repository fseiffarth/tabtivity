import { useState, type CSSProperties } from "react";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { useTagDialogsStore } from "../../stores/tagDialogs";
import { categoryColor } from "../../lib/theme/categoryColor";
import { useT } from "../../lib/i18n";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { UntestedTag } from "../common/UntestedTag";
import { CloseIcon, MoreIcon } from "../common/icons/Icon";

/**
 * The tag filter's pill, beside the box pills while a tag filter is on
 * (`boxSlice.sliceTag`): it names the tag in the tag's colour, its ✕ clears the
 * filter (always visible, as on a selected box pill), and its ⋯ opens the tag's
 * menu — export the tagged projects, manage tags. Deliberately the selected box
 * pill's own shape (`.box-chip.box-scope-pill.is-selected`), so the leading
 * segment stays one run and "the strip is filtered" reads the same either way.
 */
export function TagFilterPill() {
  const t = useT();
  const tag = useBoxSliceStore((s) => s.sliceTag);
  const setSliceTag = useBoxSliceStore((s) => s.setSliceTag);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  if (!tag) return null;
  const openMenu = (x: number, y: number) => setMenu({ x, y });
  return (
    <div className="box-pill-row tag-filter-row">
      <div
        className="box-chip box-scope-pill is-selected filtering tag-filter-pill"
        style={{ "--box-color": categoryColor(tag) } as CSSProperties}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openMenu(e.clientX, (e.currentTarget as HTMLElement).getBoundingClientRect().bottom || e.clientY);
        }}
      >
        <button
          type="button"
          className="box-chip-main"
          title={t("tagFilter.pillTitle", { tag })}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.left, r.bottom + 2);
          }}
        >
          <span className="tag-filter-hash" aria-hidden>#</span>
          <span className="box-chip-label">{tag}</span>
        </button>
        <UntestedTag id="tags.filter" />
        <button
          type="button"
          className="box-pill-more"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          title={t("tagFilter.moreTitle")}
          aria-label={t("tagFilter.moreAria", { tag })}
          onClick={(e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            openMenu(r.left, r.bottom + 2);
          }}
        >
          <MoreIcon />
        </button>
        <button
          type="button"
          className="box-pill-leave"
          title={t("tagFilter.clearTitle", { tag })}
          aria-label={t("tagFilter.clearTitle", { tag })}
          onClick={(e) => {
            e.stopPropagation();
            setSliceTag(null);
          }}
        >
          <CloseIcon />
        </button>
      </div>
      {menu && (
        <ContextMenuPortal x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="context-menu box-pill-menu">
          <button
            onClick={() => {
              setMenu(null);
              useTagDialogsStore.getState().openExport(tag);
            }}
            title={t("tagFilter.exportTitle")}
          >
            {t("tagFilter.export", { tag })} <UntestedTag id="tags.export" />
          </button>
          <button
            onClick={() => {
              setMenu(null);
              useTagDialogsStore.getState().openManager();
            }}
          >
            {t("tags.manageEllipsis")} <UntestedTag id="tags.manage" />
          </button>
          <button
            onClick={() => {
              setMenu(null);
              setSliceTag(null);
            }}
          >
            {t("tagFilter.clear")}
          </button>
        </ContextMenuPortal>
      )}
    </div>
  );
}
