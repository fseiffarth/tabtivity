/**
 * The browser's own clipboard, for the browser desktop client: the `client`
 * clipboard commands read and write the machine the user sits at, which there
 * is the browser. Both need a secure context (https or loopback) and, in most
 * browsers, the user's permission for a read; a read that is not allowed reads
 * as "no picture".
 */

/** Whether this browser can read more than text off its clipboard. */
export function canReadClipboardImage(): boolean {
  return typeof navigator.clipboard?.read === "function";
}

/** The clipboard's picture as the browser holds it, or null when there is none
 *  (or the browser will not hand it over). */
export async function readClipboardImage(): Promise<Blob | null> {
  if (!canReadClipboardImage()) return null;
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t === "image/png") ?? item.types.find((t) => t.startsWith("image/"));
      if (type) return await item.getType(type);
    }
  } catch {
    // Permission refused, or nothing readable.
  }
  return null;
}

/** `blob` as PNG bytes: the server stores a pasted picture under a `.png`
 *  name, so anything else the browser holds is redrawn. Null when the browser
 *  cannot decode it. */
export async function pngBytes(blob: Blob): Promise<Uint8Array | null> {
  if (blob.type === "image/png") return new Uint8Array(await blob.arrayBuffer());
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return png ? new Uint8Array(await png.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export function toBase64(bytes: Uint8Array): string {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}
