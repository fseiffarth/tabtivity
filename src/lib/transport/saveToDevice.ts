/**
 * Save bytes to the device the browser runs on. Always a download, never a
 * navigation: a blob URL opened as a page would run in the app's own origin,
 * and the bytes are whatever a file held.
 */
export function saveToDevice(name: string, content: BlobPart): void {
  const url = URL.createObjectURL(new Blob([content], { type: "application/octet-stream" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Not at once: the browser may not have taken the bytes yet.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
