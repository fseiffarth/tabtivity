import type { AlertItem } from "./alerts";

/** What an alert row tells the phone below its title. A card's own detail is
 *  its project's raw id (`lib/alerts`), which never leaves the desktop: the
 *  phone reads the project's name. */
export function phoneAlertDetail(item: Pick<AlertItem, "detail" | "source">, projects: readonly { id: string; name: string }[]): string {
  if (!item.source.projectId) return item.detail;
  return projects.find((entry) => entry.id === item.source.projectId)?.name ?? "";
}
