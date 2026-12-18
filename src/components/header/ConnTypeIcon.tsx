import { useT, type TranslationKey } from "../../lib/i18n";

interface Props {
  type: "lan" | "wlan";
  online: boolean;
  /** The joined network's name, when the box could name it. Wi-Fi only. */
  ssid?: string | null;
}

/** The one place the connection readout is worded, so the icon's hover text and
 *  the status cluster's folded summary can never say different things about the
 *  same link. */
export function connLabel(
  type: "lan" | "wlan",
  online: boolean,
  ssid: string | null | undefined,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  const kind = type === "wlan" ? "WiFi" : "Ethernet";
  // The name only ever qualifies Wi-Fi: an Ethernet link has no equivalent the
  // user would recognise, and an SSID left over from a previous poll would
  // otherwise outlive the network it names.
  const named = type === "wlan" && ssid ? `${kind}${t("connTypeIcon.ssidSuffix", { ssid })}` : kind;
  return `${named}${online ? "" : t("connTypeIcon.offlineSuffix")}`;
}

export function ConnTypeIcon({ type, online, ssid }: Props) {
  const t = useT();
  const label = connLabel(type, online, ssid, t);

  return (
    <svg
      className={`conn-type-icon${online ? "" : " conn-offline"}`}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label={label}
    >
      <title>{label}</title>
      {/* the shared icon set's line (`common/icons/Icon`) */}
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {type === "wlan" ? (
          <>
            <path d="M3 9.5a13 13 0 0118 0" />
            <path d="M6 13a8.6 8.6 0 0112 0" />
            <path d="M9 16.4a4.3 4.3 0 016 0" />
            <path d="M12 19.5h.01" />
          </>
        ) : (
          <>
            {/* an RJ45 socket: the stepped opening and its contacts */}
            <path d="M5 4.5h14A1.5 1.5 0 0120.5 6v9a1.5 1.5 0 01-1.5 1.5h-2.5v3h-9v-3H5A1.5 1.5 0 013.5 15V6A1.5 1.5 0 015 4.5z" />
            <path d="M7.5 8v2.5M10.5 8v2.5M13.5 8v2.5M16.5 8v2.5" />
          </>
        )}
        {/* offline: a slash, cut out of the bar's own surface */}
        {!online && (
          <>
            <path d="M4 4l16 16" stroke="var(--bg-header-solid)" strokeWidth="4" />
            <path d="M4 4l16 16" />
          </>
        )}
      </g>
    </svg>
  );
}
