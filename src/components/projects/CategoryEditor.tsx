import { useMemo, useState } from "react";
import type { ProjectEntry } from "../../types";
import { useProjectsStore } from "../../stores/projects";
import {
  categoryColor,
  cleanCategories,
  normalizeCategory,
  projectCategories,
} from "../../lib/theme/categoryColor";
import { useT } from "../../lib/i18n";
import { CloseIcon } from "../common/icons/Icon";
import { DialogShell } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { useTagDialogsStore } from "../../stores/tagDialogs";

/**
 * A project's Tags dialog (stored as its `categories`). Tags colour a project in
 * the 3D project cloud and the pill bar (see `categoryColor`), filter the strip,
 * answer the search and tick projects for export. "Manage tags…" hands over to
 * the tag manager for what acts on a tag everywhere. Reused by the pill and the
 * blob-node right-click menus.
 */
export function CategoryEditor({
  project,
  onClose,
}: {
  project: ProjectEntry;
  onClose: () => void;
}) {
  const t = useT();
  const setProjectCategories = useProjectsStore((s) => s.setProjectCategories);

  const [selected, setSelected] = useState<string[]>(() => projectCategories(project));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await setProjectCategories(project.id, cleanCategories(selected));
      onClose();
    } catch {
      setSaving(false);
    }
  };

  return (
    <DialogShell
      frame="project-dialog"
      className="category-editor"
      scroll
      title={<>{project.name} — {t("categoryEditor.titleSuffix")}</>}
      onDismiss={onClose}
    >
        <div className="project-dialog-path">{t("categoryEditor.desc")}</div>

        <TagChipsField value={selected} onChange={setSelected} autoFocus />

        <div className="project-dialog-actions">
          <button
            type="button"
            className="dialog-actions-lead"
            disabled={saving}
            onClick={() => {
              onClose();
              useTagDialogsStore.getState().openManager();
            }}
          >
            {t("tags.manageEllipsis")} <UntestedTag id="tags.manage" />
          </button>
          <button type="button" onClick={onClose} disabled={saving}>{t("common.cancel")}</button>
          <button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? t("categoryEditor.saving") : t("categoryEditor.save")}
          </button>
        </div>
    </DialogShell>
  );
}

/**
 * Picking a set of tags: every tag in use across all projects (plus the ones
 * just added) as toggle chips, so tagging is a click, and a free-text field
 * that adds a new one. The project's Tags dialog and New project share it.
 */
export function TagChipsField({
  value,
  onChange,
  autoFocus = false,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  autoFocus?: boolean;
}) {
  const t = useT();
  const projects = useProjectsStore((s) => s.projects);
  const [input, setInput] = useState("");

  // Every tag in use across all projects, plus any the user just added, so
  // previously-used tags are one click to reapply.
  const known = useMemo(() => {
    const all = projects.flatMap((p) => projectCategories(p));
    return cleanCategories([...all, ...value]);
  }, [projects, value]);

  const selectedKeys = useMemo(() => new Set(value.map((c) => c.toLowerCase())), [value]);

  const toggle = (cat: string) => {
    const key = cat.toLowerCase();
    onChange(value.some((c) => c.toLowerCase() === key) ? value.filter((c) => c.toLowerCase() !== key) : [...value, cat]);
  };

  const addNew = () => {
    const c = normalizeCategory(input);
    if (!c) return;
    if (!value.some((s) => s.toLowerCase() === c.toLowerCase())) onChange([...value, c]);
    setInput("");
  };

  return (
    <>
      {known.length > 0 && (
        <div className="category-chip-row">
          {known.map((cat) => {
            const on = selectedKeys.has(cat.toLowerCase());
            return (
              <button
                type="button"
                key={cat.toLowerCase()}
                className={`category-chip${on ? " on" : ""}`}
                style={{ "--cat-color": categoryColor(cat) } as React.CSSProperties}
                onClick={() => toggle(cat)}
                aria-pressed={on}
                title={t(on ? "categoryEditor.removeCategory" : "categoryEditor.addCategory")}
              >
                <span className="category-chip-dot" />
                {cat}
                {on && <span className="category-chip-x" aria-hidden><CloseIcon /></span>}
              </button>
            );
          })}
        </div>
      )}

      <label>
        {t("categoryEditor.addLabel")}
        <div className="category-add-row">
          <input
            type="text"
            value={input}
            autoFocus={autoFocus}
            placeholder={t("categoryEditor.placeholder")}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                // Stop here: inside a form (New project) Enter must add the
                // tag, not submit the form.
                e.stopPropagation();
                addNew();
              }
            }}
          />
          <button type="button" onClick={addNew} disabled={!input.trim()}>{t("common.add")}</button>
        </div>
      </label>
    </>
  );
}
