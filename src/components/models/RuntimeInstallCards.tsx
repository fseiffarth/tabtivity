import { useEffect, useState } from "react";
import type { LocalRuntimeKind, RuntimeAnswer, RuntimeInstallOffer } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import {
  INSTALLABLE_KINDS,
  errorKey,
  installAddress,
  kindLabelKey,
  localRuntimeInstallOffer,
  runtimeErrorCode,
  runtimeErrorDetail,
  whyKey,
} from "../../lib/agents/localRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The Local models page's **Other runtimes** row: one card per kind the app can
 * install itself (llama.cpp, LM Studio, Lemonade). **Install** saves the runtime
 * at `installAddress(kind)`, opens its tab and asks that tab to run the install
 * (`useRuntimeProcess`: backend-run, in the install sandbox, never in a shell
 * tab). A kind already saved shows **Open** instead; a kind with no install here
 * shows the backend's reason on a disabled button. The offers are read while the
 * page is shown (no network: the backend only says what it could do); the row
 * is left out once every kind is saved, and while the saved list is unread.
 */
export function RuntimeInstallCards({
  active,
  onOpenRuntime,
}: {
  active: boolean;
  onOpenRuntime: (id: string) => void;
}) {
  const t = useT();
  const runtimes = useLocalRuntimesStore((s) => s.runtimes);
  const loaded = useLocalRuntimesStore((s) => s.loaded);
  const add = useLocalRuntimesStore((s) => s.add);
  const requestInstall = useLocalRuntimesStore((s) => s.requestInstall);
  const [offers, setOffers] = useState<Partial<Record<LocalRuntimeKind, RuntimeAnswer<RuntimeInstallOffer>>>>({});
  const [adding, setAdding] = useState<LocalRuntimeKind | null>(null);
  const [errors, setErrors] = useState<Partial<Record<LocalRuntimeKind, string>>>({});

  useEffect(() => {
    if (!active) return;
    let alive = true;
    for (const kind of INSTALLABLE_KINDS) {
      localRuntimeInstallOffer(kind)
        .then((answer) => alive && setOffers((o) => ({ ...o, [kind]: answer })))
        .catch(() => {});
    }
    return () => {
      alive = false;
    };
  }, [active]);

  const savedOf = (kind: LocalRuntimeKind) => runtimes.find((r) => r.kind === kind) ?? null;
  if (!loaded || INSTALLABLE_KINDS.every((k) => savedOf(k) !== null)) return null;

  const install = async (kind: LocalRuntimeKind) => {
    setAdding(kind);
    setErrors((e) => ({ ...e, [kind]: undefined }));
    try {
      const info = await add({ kind, baseUrl: installAddress(kind), label: null });
      requestInstall(info.id);
      onOpenRuntime(info.id);
    } catch (err) {
      const key = errorKey(err);
      setErrors((e) => ({ ...e, [kind]: key ? t(key) : (runtimeErrorDetail(err) ?? runtimeErrorCode(err)) }));
    } finally {
      setAdding(null);
    }
  };

  return (
    <section className="lm-section">
      <div className="lm-heading">
        <h3 className="lm-heading-title">{t("localRuntime.page.title")}</h3>
        <UntestedTag id="localRuntime.page" />
      </div>
      <div className="lm-grid">
        {INSTALLABLE_KINDS.map((kind) => {
          const kindName = t(kindLabelKey(kind)!);
          const saved = savedOf(kind);
          const offer = offers[kind];
          const known = offer?.state === "known" ? offer.value : null;
          const why = offer?.state === "unsupported" ? (whyKey(offer.value) ? t(whyKey(offer.value)!) : offer.value) : null;
          const error = errors[kind];
          return (
            <article key={kind} className="lm-card">
              <header className="lm-card-head">
                <span className="lm-dot-off" aria-hidden="true" />
                <h4 className="lm-card-name">{kindName}</h4>
              </header>
              <div className="lm-facts">
                {saved
                  ? t("localRuntime.page.saved", { address: saved.baseUrl ?? "" })
                  : (why ??
                    (known?.version
                      ? t("localRuntime.page.version", { version: known.version })
                      : t(`localRuntime.page.desc.${kind}` as TranslationKey)))}
              </div>
              {error && (
                <p className="project-dialog-error" role="alert">
                  {error}
                </p>
              )}
              <footer className="lm-card-foot">
                <div className="lm-actions">
                  {saved ? (
                    <button type="button" className="settings-btn sm" onClick={() => onOpenRuntime(saved.id)}>
                      {t("localRuntime.page.open")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary lm-btn"
                      disabled={!known || adding !== null}
                      title={
                        known
                          ? known.version
                            ? t("localRuntime.install.title", { kind: kindName, version: known.version })
                            : t("localRuntime.install.titleUnpinned", { kind: kindName })
                          : (why ?? undefined)
                      }
                      onClick={() => void install(kind)}
                    >
                      {adding === kind ? t("common.loading") : t("localRuntime.page.install")}
                    </button>
                  )}
                </div>
              </footer>
            </article>
          );
        })}
      </div>
    </section>
  );
}
