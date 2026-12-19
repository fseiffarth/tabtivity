import { useMemo, useState, type CSSProperties } from "react";
import { useProjectsStore } from "../../stores/projects";
import { useBoxSliceStore } from "../../stores/boxSlice";
import { useTagDialogsStore } from "../../stores/tagDialogs";
import { categoryColor, projectCategories } from "../../lib/theme/categoryColor";
import { hasTag, normalizeTag, tagCounts, tagKey } from "../../../shared/projectTags";
import { useT } from "../../lib/i18n";
import { DialogShell, useDialogs } from "../common/PromptDialogs";
import { ErrorNote } from "../common/ErrorNote";
import { UntestedTag } from "../common/UntestedTag";

/**
 * "Manage tags…": every tag in use, with how many projects carry it, and what
 * can be done to a tag as a whole — show only its projects (the strip's tag
 * filter), export them, rename it everywhere (a name another tag already has
 * merges the two), delete it from every project. Per-project tagging stays in
 * the project's own Tags dialog (`CategoryEditor`).
 */
export function TagManagerDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const projects = useProjectsStore((s) => s.projects);
  const renameTag = useProjectsStore((s) => s.renameTag);
  const sliceTag = useBoxSliceStore((s) => s.sliceTag);
  const { promptText, confirmAction, dialogs } = useDialogs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const rows = useMemo(() => tagCounts(projects.map((p) => projectCategories(p))), [projects]);

  const run = async (from: string, to: string) => {
    setBusy(true);
    setError("");
    try {
      await renameTag(from, to);
      // The filter follows its tag: renamed, it shows the new name; deleted
      // or merged away, `dropTagIfGone` clears it once the projects update.
      const filter = useBoxSliceStore.getState().sliceTag;
      if (filter && tagKey(filter) === tagKey(from)) {
        useBoxSliceStore.setState({ sliceTag: normalizeTag(to) || null });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const rename = async (tag: string) => {
    const next = await promptText({
      title: t("tags.renameTitle", { tag }),
      label: t("tags.renameLabel"),
      initial: tag,
      unchanged: tag,
      confirmLabel: t("common.rename"),
      validate: (value) => (normalizeTag(value) ? null : t("tags.nameRequired")),
    });
    if (next === null || normalizeTag(next) === tag) return;
    const into = rows.find((r) => tagKey(r.tag) === tagKey(next) && tagKey(r.tag) !== tagKey(tag));
    if (into) {
      const ok = await confirmAction({
        title: t("tags.mergeTitle", { from: tag, into: into.tag }),
        body: t("tags.mergeBody", { from: tag, into: into.tag }),
        confirmLabel: t("tags.mergeConfirm"),
      });
      if (!ok) return;
      await run(tag, into.tag);
      return;
    }
    await run(tag, next);
  };

  const remove = async (tag: string, count: number) => {
    const ok = await confirmAction({
      title: t("tags.deleteTitle", { tag }),
      body: t("tags.deleteBody", { tag, count: String(count) }),
      confirmLabel: t("common.delete"),
      danger: true,
    });
    if (ok) await run(tag, "");
  };

  return (
    <DialogShell
      frame="project-dialog"
      className="category-editor tag-manager"
      scroll
      title={<>{t("tags.managerTitle")} <UntestedTag id="tags.manage" /></>}
      onDismiss={onClose}
      closeDisabled={busy}
    >
      <div className="project-dialog-path">{t("tags.managerDesc")}</div>
      {rows.length === 0 && <p className="settings-help">{t("tags.managerEmpty")}</p>}
      {rows.length > 0 && (
        <div className="tag-manager-list">
          {rows.map(({ tag, count }) => {
            const filtering = !!sliceTag && hasTag([sliceTag], tag);
            return (
              <div key={tag.toLowerCase()} className="tag-manager-row">
                <span
                  className={`category-chip${filtering ? " on" : ""}`}
                  style={{ "--cat-color": categoryColor(tag) } as CSSProperties}
                >
                  <span className="category-chip-dot" />
                  {tag}
                </span>
                <span className="tag-manager-count">{t(count === 1 ? "tags.projectCountOne" : "tags.projectCountMany", { count: String(count) })}</span>
                <span className="tag-manager-actions">
                  <button
                    type="button"
                    disabled={busy}
                    title={t("tags.showOnlyTitle", { tag })}
                    onClick={() => {
                      useBoxSliceStore.getState().setSliceTag(filtering ? null : tag);
                      onClose();
                    }}
                  >
                    {filtering ? t("tagFilter.clear") : t("tags.showOnly")}
                  </button>
                  <button type="button" disabled={busy} onClick={() => useTagDialogsStore.getState().openExport(tag)}>
                    {t("tags.export")}
                  </button>
                  <button type="button" disabled={busy} onClick={() => void rename(tag)}>
                    {t("common.rename")}
                  </button>
                  <button type="button" className="danger" disabled={busy} onClick={() => void remove(tag, count)}>
                    {t("common.delete")}
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      {error && <ErrorNote error={error} />}
      <div className="project-dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>
          {t("common.close")}
        </button>
      </div>
      {dialogs}
    </DialogShell>
  );
}
