import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ConnTypeIcon, connLabel } from "./ConnTypeIcon";
import { BatteryIndicator } from "./BatteryIndicator";
import { useQuiesce, saverInterval, usePowerStore } from "../../stores/power";
import { useHeaderStatusReport } from "../../stores/headerStatus";
import { useT } from "../../lib/i18n";

/**
 * The status bar's two plain readouts as self-contained items, so either can
 * stand on whichever side the user dragged it to (`APP_ICONS`). Each reports its
 * own line and tone to the summary lamp of the side it is on, and draws nothing
 * when the machine has nothing to say.
 */
export function ConnReadout() {
  const t = useT();
  const quiesce = useQuiesce();
  const [online, setOnline] = useState(navigator.onLine);
  const [connType, setConnType] = useState<string | null>(null);
  const [ssid, setSsid] = useState<string | null>(null);

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    // The name is asked for only once the type probe has said "wlan": naming
    // the network costs its own process spawn on every platform, and an
    // Ethernet machine has no answer to give. Clearing it on any other type is
    // what keeps a stale SSID from outliving the link it named.
    const poll = () =>
      invoke<string>("network_conn_type")
        .then(async (kind) => {
          setConnType(kind);
          if (kind !== "wlan") {
            setSsid(null);
            return;
          }
          const name = await invoke<string>("network_wifi_ssid").catch(() => "");
          setSsid(name.trim() || null);
        })
        .catch(() => {});
    poll();
    const id = setInterval(poll, saverInterval(10_000, quiesce));
    return () => clearInterval(id);
  }, [quiesce]);

  const kind = connType === "lan" || connType === "wlan" ? connType : null;
  const shown = kind !== null || !online;
  useHeaderStatusReport(
    "conn",
    shown ? { tone: online ? "ok" : "alert", label: connLabel(kind ?? "wlan", online, ssid, t) } : null,
  );
  return shown ? <ConnTypeIcon type={kind ?? "wlan"} online={online} ssid={ssid} /> : null;
}

export function BatteryReadout() {
  const t = useT();
  const supported = usePowerStore((s) => s.supported);
  const percentage = usePowerStore((s) => s.percentage);
  const onBattery = usePowerStore((s) => s.onBattery);
  const pct = percentage == null ? null : Math.round(Math.min(100, Math.max(0, percentage)));
  useHeaderStatusReport(
    "battery",
    supported
      ? {
          // Only a flat battery on its own power is worth reddening the summary
          // lamp for. On mains, or merely low-ish, it is `ok` — a laptop at 35%
          // is not news.
          tone: onBattery && pct != null && pct <= 15 ? "alert" : "ok",
          label:
            pct == null
              ? t("batteryIndicator.unknown")
              : `${pct}%${!onBattery ? t("batteryIndicator.pluggedSuffix") : ""}`,
        }
      : null,
  );
  return supported ? <BatteryIndicator percentage={percentage} plugged={!onBattery} /> : null;
}
