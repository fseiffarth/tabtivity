import { useT } from "../../../src/lib/i18n";
import type { PageMode } from "../htmlPage";
import { OptionSheet } from "./OptionSheet";

/** How many of the page's outside hosts the question names before "and n more". */
const SHOWN_HOSTS = 8;

/**
 * The question before an HTML page opens in the browser with outside loads
 * (`outsideHosts`): the hosts it would load from, for the reader to approve.
 * Allow opens it with `https:` loads (`net`); the other option, and any
 * dismissal (✕, Back, a tap beside the sheet), opens it all the same with
 * nothing loaded from outside (`offline`).
 */
export function HtmlOpenSheet({ name, hosts, onOpen }: {
  name: string;
  hosts: readonly string[];
  onOpen: (mode: PageMode) => void;
}) {
  const t = useT();
  const more = hosts.length - SHOWN_HOSTS;
  return <OptionSheet
    title={t("mobile.outbox.html.askTitle", { name })}
    note={{ text: t("mobile.outbox.html.askNote") }}
    options={[
      { key: "net", label: t("mobile.outbox.html.allow"), current: false, section: "act" },
      { key: "offline", label: t("mobile.outbox.html.withoutNet"), current: false, section: "other" },
    ]}
    waiting=""
    busy={false}
    onPick={(key) => onOpen(key === "net" ? "net" : "offline")}
    onClose={() => onOpen("offline")}
  >
    <ul className="html-open-hosts" aria-label={t("mobile.outbox.html.hosts")}>
      {hosts.slice(0, SHOWN_HOSTS).map((host) => <li key={host}>{host}</li>)}
      {more > 0 && <li>{t("mobile.outbox.html.moreHosts", { count: more })}</li>}
    </ul>
  </OptionSheet>;
}
