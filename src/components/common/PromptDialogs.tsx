import { topModal, useModalFocus } from "../../hooks/useModalFocus";
import { type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useState } from "react";
import { UntestedTag } from "./UntestedTag";
import { createPortal } from "react-dom";
import { useT } from "../../lib/i18n";
import { QUEUED_CONFIRM_DELAY_MS } from "../../lib/queuedConfirm";
import type { UntestedId } from "../../lib/untested";
import { ErrorNote } from "./ErrorNote";
import { CloseIcon } from "./icons/Icon";
import { TimeField } from "./TimeField";

/**
 * The three shapes every in-app question takes — ask for a name, ask yes/no,
 * say something happened — in Tabtivity's own chrome.
 *
 * `RenameDialog` replaced one `window.prompt()` because WebKitGTK draws it as a
 * bare browser alert headed with the page origin ("localhost:1420 says" in a dev
 * window, a blank system box in a packaged one): themeless, unable to say which
 * folder the file is in, and throwing the typed name away when the operation
 * fails. Every *other* side-panel gesture kept the native box, so the panel
 * asked its questions two different ways depending on which one you clicked —
 * a rename in Tabtivity's dialog, "New File" next to it in the browser's.
 *
 * So the rename dialog's chrome is generalized here rather than copied a
 * seventh time: `.file-delete-dialog` is the file-operation family's surface
 * (accent top rail, canonical header, right-aligned actions), and these are the
 * same family of question. `RenameDialog` is now a thin wrapper over
 * `TextPromptDialog`, so the two can no longer drift apart.
 *
 * Two ways to use them: mount a component directly when the dialog is a piece
 * of the view's state (what `RenameDialog` does), or call `useDialogs()` and
 * `await` it where a `window.prompt`/`confirm`/`alert` used to sit inline —
 * which keeps the straight-line shape of the handlers that had one.
 */

/** A `window.prompt` replacement. */
export type TextPromptSpec = {
  title: ReactNode;
  /** Prose above the field. Newlines survive (`.file-delete-body`). */
  body?: ReactNode;
  /** Field label — screen-reader only; the title carries the visible question. */
  label: string;
  /** Pre-filled value. */
  initial?: string;
  /** Confirm button text; defaults to "Save". */
  confirmLabel?: string;
  /** Select the stem instead of the whole value on focus — renaming a file
   *  almost never means renaming ".tsx". */
  selectStem?: boolean;
  /** A value that means "no change": confirm stays disabled while it is typed. */
  unchanged?: string;
  /** Accept an empty value (a lock reason, say) rather than requiring text. */
  allowEmpty?: boolean;
  /** Refuse a value with a message shown next to the field. */
  validate?: (value: string) => string | null;
  /** Ask for a clock time: `TimeField` instead of the text box; the value is
   *  `"HH:MM"`. Needs an `initial` time. */
  time?: boolean;
};

/** A `window.confirm` replacement. */
export type ConfirmSpec = {
  title: ReactNode;
  body: ReactNode;
  /** Confirm button text; defaults to "OK". */
  confirmLabel?: string;
  /** Cancel button text; defaults to "Cancel". For a plain yes/no question,
   *  where the other answer is not "back out". */
  cancelLabel?: string;
  /** Paints the confirm button as the destructive action. */
  danger?: boolean;
};

/** One entry of a pick-one question. */
export type ChoiceOption = {
  id: string;
  label: ReactNode;
  /** Secondary text beside the label (a branch name, a size). */
  detail?: ReactNode;
  /** Tooltip — the full path behind a short label. */
  hint?: string;
  /** The option Enter picks straight away; painted as the current one. */
  current?: boolean;
};

/** A pick-one question the browser never had a box for. */
export type ChoiceSpec = {
  title: ReactNode;
  body?: ReactNode;
  options: ChoiceOption[];
  /** The asking feature's row in the untested register (`lib/untested`):
   *  set → the title wears the pill until that row is stamped tested. */
  untested?: UntestedId;
};

/** A `window.alert` replacement. */
export type MessageSpec = {
  title: ReactNode;
  body: ReactNode;
  /** Reports a failure (the message rides the error box). */
  error?: boolean;
};

/**
 * Whether question `id`'s confirm button may act yet. A question that waited in
 * a queue appears the instant the one before it is answered, often under the
 * same pointer — and so does one asked right after an answer (the next gate of
 * the same action, a file that changed since): the second click of a fast
 * double click on "Run" or "Open" would answer it unseen. So for a `queued`
 * question the confirm button ignores clicks (and Enter, which reaches a
 * button as a click) for [`QUEUED_CONFIRM_DELAY_MS`] after it appears; Cancel
 * and Escape act at once. A question shown on its own is armed from the start.
 */
export function useConfirmArmed(id: number | null, queued: boolean): boolean {
  const [armed, setArmed] = useState<number | null>(null);
  useEffect(() => {
    if (id === null || !queued) return;
    const timer = setTimeout(() => setArmed(id), QUEUED_CONFIRM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [id, queued]);
  return id !== null && (!queued || armed === id);
}

/** The one modal dialog frame: portaled, backdrop-dismissed, focus held and
 *  given back (`useModalFocus`), lifted above an elevated dialog it opens from.
 *  Every new modal dialog wears it rather than building `.modal-backdrop`
 *  itself (`theme/DialogShellRatchet.test.ts`; the `add-menu` skill). The
 *  surface's paint is the floating recipe's (`apps.css`), reached through
 *  `frame`; the body's text colour comes from it too, so nothing here sets one.
 *
 *  - `title` draws the settings-style header: a `.settings-title-row` with the
 *    title and a close button (`onClose`, else `onDismiss`). Without it, put an
 *    `<h2>` first in `children`; it labels the dialog either way.
 *  - `scroll` makes a dialog whose body can overflow: the frame clips
 *    (`dialog-framed`) and `children` scroll inside a `.dialog-scroll`, the
 *    title row staying fixed above them. */
export function DialogShell({
  onDismiss,
  children,
  className,
  frame = "file-delete-dialog",
  title,
  onClose,
  closeDisabled = false,
  scroll = false,
}: {
  onDismiss: () => void;
  children: ReactNode;
  /** Extra class beside the frame's (a wider box, say). */
  className?: string;
  /** The family surface the box wears: the short prompt's
   *  `file-delete-dialog`, `project-dialog` for a form or a question that keeps
   *  the settings-style header, `settings-dialog` / `stats-dialog` for those
   *  two families' wider boxes. */
  frame?: "file-delete-dialog" | "project-dialog" | "settings-dialog" | "stats-dialog";
  /** The header's title: renders the title row with a close button. */
  title?: ReactNode;
  /** What the header's close button does; `onDismiss` when left out. */
  onClose?: () => void;
  /** Holds the close button while the dialog is busy (a save in flight). */
  closeDisabled?: boolean;
  /** The body scrolls inside a clipped frame (`dialog-framed` + `.dialog-scroll`). */
  scroll?: boolean;
}) {
  const t = useT();
  // Read before this frame registers itself: a question asked from inside an
  // elevated dialog (a to-do card over its board) must ride above that dialog,
  // or it opens underneath it at the plain modal layer.
  const [elevated] = useState(() => !!topModal()?.closest(".modal-backdrop-elevated"));
  const ref = useModalFocus(onDismiss);
  const titleId = useId();
  useLayoutEffect(() => {
    const heading = ref.current?.querySelector("h2");
    if (heading) heading.id = titleId;
  }, [ref, titleId]);
  return createPortal(
    <div
      className={elevated ? "modal-backdrop modal-backdrop-elevated" : "modal-backdrop"}
      onMouseDown={(e) => {
        // A portal leaves the DOM but not React's tree: unstopped, a press on
        // this backdrop would bubble into whatever mounted the dialog — a host
        // dialog's own dismissing backdrop, the header's window-drag handler.
        e.stopPropagation();
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      <div
        ref={ref}
        tabIndex={-1}
        aria-labelledby={titleId}
        className={[frame, scroll ? "dialog-framed" : "", className ?? ""].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {title !== undefined && (
          <div className="settings-title-row">
            <h2>{title}</h2>
            <button
              type="button"
              className="dialog-close-btn"
              aria-label={t("common.close")}
              disabled={closeDisabled}
              onClick={onClose ?? onDismiss}
            >
              <CloseIcon />
            </button>
          </div>
        )}
        {scroll ? <div className="dialog-scroll">{children}</div> : children}
        <UntestedTag id="desktop.modalFocus" />
      </div>
    </div>,
    document.body,
  );
}

export function TextPromptDialog({
  title,
  body,
  label,
  initial = "",
  confirmLabel,
  selectStem = false,
  unchanged,
  allowEmpty = false,
  validate,
  time = false,
  onCancel,
  onSubmit,
}: TextPromptSpec & {
  onCancel: () => void;
  /** Performs the operation. Rejecting keeps the dialog open with the reason on
   *  it — the typed value is usually one character away from working, and
   *  closing would make the user type it again. Resolving leaves closing to the
   *  caller (which unmounts this). */
  onSubmit: (value: string) => Promise<void> | void;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const errorId = useId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const trimmed = value.trim();
  const submittable = !busy && (allowEmpty || trimmed.length > 0) && trimmed !== unchanged;

  async function submit() {
    if (!submittable) return;
    const complaint = validate?.(trimmed) ?? null;
    if (complaint) {
      setError(complaint);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(trimmed);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }

  return (
    <DialogShell onDismiss={() => !busy && onCancel()}>
      <h2>{title}</h2>
      {body != null && <p className="file-delete-body">{body}</p>}
      {time ? <TimeField
        className="cal-input"
        aria-label={label}
        value={value}
        required
        disabled={busy}
        onChange={(next) => {
          setValue(next);
          setError(null);
        }}
        onKeyDown={(e) => {
          // Enter on AM/PM flips it; with a segment still empty, `value` is the
          // time from before it was cleared, not what the field shows.
          if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
          const segments = e.target.closest(".time-field")?.querySelectorAll("input") ?? [];
          if (Array.from(segments).every((segment) => segment.value)) void submit();
        }}
      /> : <input
        className="file-paste-name"
        autoFocus
        aria-label={label}
        aria-invalid={!!error}
        aria-describedby={error ? errorId : undefined}
        value={value}
        disabled={busy}
        onChange={(e) => {
          setValue(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
        onFocus={(e) => {
          const dot = selectStem ? initial.lastIndexOf(".") : -1;
          e.currentTarget.setSelectionRange(0, dot > 0 ? dot : initial.length);
        }}
      />}
      {error && <ErrorNote id={errorId} role="alert" className="file-delete-path file-delete-error" error={error} />}
      <div className="file-delete-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </button>
        <button type="button" onClick={submit} disabled={!submittable}>
          {confirmLabel ?? t("common.save")}
        </button>
      </div>
    </DialogShell>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger = false,
  onCancel,
  onConfirm,
}: ConfirmSpec & { onCancel: () => void; onConfirm: () => void }) {
  const t = useT();
  return (
    <DialogShell onDismiss={onCancel}>
      <h2>{title}</h2>
      <p className="file-delete-body">{body}</p>
      <div className="file-delete-actions">
        <button type="button" autoFocus={danger} onClick={onCancel}>
          {cancelLabel ?? t("common.cancel")}
        </button>
        <button
          type="button"
          className={danger ? "danger" : undefined}
          autoFocus={!danger}
          onClick={onConfirm}
        >
          {confirmLabel ?? t("common.ok")}
        </button>
      </div>
    </DialogShell>
  );
}

/**
 * A yes/no question whose "yes" is work that can fail: the confirm button runs
 * `onConfirm`, shows `busyLabel` while it runs, closes when it resolves, and
 * keeps the dialog open with the reason when it rejects. Escape, the backdrop
 * and × do nothing while it runs. The project pill's danger-zone confirms
 * (archive, forget, detach, unpublish, delete history) are all this one.
 *
 * `children` is the prose under the title; a function receives the confirm
 * action, for a field whose Enter confirms (the typed-name gate). `armed`
 * gates the confirm button on top of "not busy".
 */
export function AsyncConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  danger = false,
  armed = true,
  autoFocusConfirm = true,
  onConfirm,
  onClose,
}: {
  title: ReactNode;
  children: ReactNode | ((confirm: () => void) => ReactNode);
  confirmLabel: ReactNode;
  busyLabel: ReactNode;
  /** Paints the confirm button as the destructive action. */
  danger?: boolean;
  armed?: boolean;
  /** Off when the body has its own focused field. */
  autoFocusConfirm?: boolean;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = armed && !busy;

  const run = async () => {
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };
  const confirm = () => void run();
  const dismiss = () => {
    if (!busy) onClose();
  };

  return (
    <DialogShell frame="project-dialog" onDismiss={dismiss}>
      <div className="settings-title-row">
        <h2>{title}</h2>
        <button aria-label={t("common.close")} type="button" className="dialog-close-btn" onClick={dismiss}><CloseIcon /></button>
      </div>
      {typeof children === "function" ? children(confirm) : children}
      {error && <ErrorNote className="project-dialog-error" error={error} />}
      <div className="project-dialog-actions">
        <button type="button" onClick={onClose} disabled={busy}>{t("common.cancel")}</button>
        <button
          type="button"
          className={danger ? "danger" : undefined}
          autoFocus={autoFocusConfirm}
          onClick={confirm}
          disabled={!ready}
        >
          {busy ? busyLabel : confirmLabel}
        </button>
      </div>
    </DialogShell>
  );
}

export function MessageDialog({
  title,
  body,
  error = false,
  onClose,
}: MessageSpec & { onClose: () => void }) {
  const t = useT();
  return (
    <DialogShell onDismiss={onClose}>
      <h2>{title}</h2>
      <p className={`file-delete-body${error ? " file-delete-error-text" : ""}`}>{body}</p>
      <div className="file-delete-actions">
        <button type="button" autoFocus onClick={onClose}>
          {t("common.ok")}
        </button>
      </div>
    </DialogShell>
  );
}

/**
 * Pick one of a few named things. Each option is its own button — the whole
 * row, not a radio plus a confirm — because the question is always "which
 * one", never "are you sure": one click answers it, Escape or the backdrop
 * declines it. The `current` option takes focus so Enter is the default.
 */
export function ChoiceDialog({
  title,
  body,
  options,
  untested,
  onCancel,
  onPick,
}: ChoiceSpec & { onCancel: () => void; onPick: (id: string) => void }) {
  const t = useT();
  const focusId = options.find((o) => o.current)?.id ?? options[0]?.id;
  return (
    <DialogShell onDismiss={onCancel}>
      <h2>
        {title}
        {untested && <UntestedTag id={untested} />}
      </h2>
      {body != null && <p className="file-delete-body">{body}</p>}
      <div className="file-delete-choices" role="listbox" aria-label={typeof title === "string" ? title : undefined}>
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="option"
            aria-selected={!!o.current}
            className={`file-delete-choice${o.current ? " current" : ""}`}
            title={o.hint}
            autoFocus={o.id === focusId}
            onClick={() => onPick(o.id)}
          >
            <span className="file-delete-choice-label">{o.label}</span>
            {o.detail != null && <span className="file-delete-choice-detail">{o.detail}</span>}
          </button>
        ))}
      </div>
      <div className="file-delete-actions">
        <button type="button" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </DialogShell>
  );
}

type Pending =
  | { kind: "prompt"; spec: TextPromptSpec; run?: (v: string) => Promise<void>; done: (v: string | null) => void }
  | { kind: "confirm"; spec: ConfirmSpec; done: (v: boolean) => void }
  | { kind: "choice"; spec: ChoiceSpec; done: (v: string | null) => void }
  | { kind: "message"; spec: MessageSpec; done: () => void };

/**
 * `await`-able dialogs for handlers that used to call the browser's.
 *
 * One slot, not a queue: these are answers to a gesture the user just made, and
 * the flows that chain them (confirm → act → report) `await` each in turn, so a
 * second question can only exist once the first is answered.
 *
 * Mount `dialogs` once in the component's tree — beside, not inside, any
 * element whose `onKeyDown` closes a host dialog on Escape: the portal leaves
 * the DOM, but React still bubbles its key events through the component tree,
 * so that handler would see this dialog's Escape before the modal stack does.
 * (Presses are contained by `DialogShell` itself.) `promptText` resolves to the
 * trimmed value or `null` if dismissed; pass `run` to perform the work from
 * inside the dialog, so a failure keeps it open with the typed value intact
 * instead of discarding it.
 */
export function useDialogs() {
  const [pending, setPending] = useState<Pending | null>(null);

  const promptText = useCallback(
    (spec: TextPromptSpec, run?: (value: string) => Promise<void>) =>
      new Promise<string | null>((resolve) =>
        setPending({ kind: "prompt", spec, run, done: resolve }),
      ),
    [],
  );
  const confirmAction = useCallback(
    (spec: ConfirmSpec) =>
      new Promise<boolean>((resolve) => setPending({ kind: "confirm", spec, done: resolve })),
    [],
  );
  const showMessage = useCallback(
    (spec: MessageSpec) =>
      new Promise<void>((resolve) => setPending({ kind: "message", spec, done: resolve })),
    [],
  );
  const chooseOption = useCallback(
    (spec: ChoiceSpec) =>
      new Promise<string | null>((resolve) =>
        setPending({ kind: "choice", spec, done: resolve }),
      ),
    [],
  );

  let dialogs: ReactNode = null;
  if (pending?.kind === "prompt") {
    const { spec, run, done } = pending;
    dialogs = (
      <TextPromptDialog
        {...spec}
        onCancel={() => {
          setPending(null);
          done(null);
        }}
        onSubmit={async (value) => {
          // Awaited *before* closing: a rejection is the dialog's to show.
          await run?.(value);
          setPending(null);
          done(value);
        }}
      />
    );
  } else if (pending?.kind === "confirm") {
    const { spec, done } = pending;
    dialogs = (
      <ConfirmDialog
        {...spec}
        onCancel={() => {
          setPending(null);
          done(false);
        }}
        onConfirm={() => {
          setPending(null);
          done(true);
        }}
      />
    );
  } else if (pending?.kind === "choice") {
    const { spec, done } = pending;
    dialogs = (
      <ChoiceDialog
        {...spec}
        onCancel={() => {
          setPending(null);
          done(null);
        }}
        onPick={(id) => {
          setPending(null);
          done(id);
        }}
      />
    );
  } else if (pending?.kind === "message") {
    const { spec, done } = pending;
    dialogs = (
      <MessageDialog
        {...spec}
        onClose={() => {
          setPending(null);
          done();
        }}
      />
    );
  }

  return { promptText, confirmAction, showMessage, chooseOption, dialogs };
}
