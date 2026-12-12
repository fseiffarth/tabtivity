/**
 * The project wheel's last lists, kept for the page's life (`wheelRows.ts`
 * reads them). Apart from the reading, so that `forgetDeviceData` can drop them
 * without loading a screen's code.
 */
import type { ActivityTab, ProjectRow } from "../api";

export interface WheelData { rows: ProjectRow[]; tabs: ActivityTab[]; at: number }

let cached: WheelData | null = null;

export function cachedWheelData(): WheelData | null {
  return cached;
}

export function keepWheelData(data: WheelData): WheelData {
  cached = data;
  return data;
}

/** Part of `forgetDeviceData`, and the tests' clean start. */
export function forgetWheelData(): void {
  cached = null;
}
