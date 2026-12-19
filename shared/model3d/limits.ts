// What a host lets the viewer open. A model file is untrusted input, so the
// caps are the core's, not each host's: both call these.

import type { ModelFormat } from "./formats";

export type ModelHost = "desktop" | "phone";

const MIB = 1024 * 1024;

/** The most triangles a host draws: 5 M on the desktop, 1.5 M on the phone,
 *  and 1 M under software paint (`lowPower`) whichever the host. */
export function modelTriangleCap(host: ModelHost, lowPower = false): number {
  const base = host === "phone" ? 1_500_000 : 5_000_000;
  return lowPower ? Math.min(base, 1_000_000) : base;
}

/** The largest file a host opens. Text formats (OBJ, ASCII STL, ASCII PLY) cost
 *  far more to parse per byte than binary ones, so they get less.
 *  Desktop: text 64 MiB, binary 256 MiB. Phone: text 24 MiB, binary 48 MiB.
 *  `ascii` undefined means "not known yet" (before the bytes are read): OBJ is
 *  text, everything else gets its binary cap, the larger. `parseModel` checks
 *  again with the real answer once it has the bytes. */
export function modelByteCap(format: ModelFormat, host: ModelHost, ascii?: boolean): number {
  const text = ascii ?? format === "obj";
  if (host === "phone") return text ? 24 * MIB : 48 * MIB;
  return text ? 64 * MIB : 256 * MIB;
}

/** Whether these bytes are one of the text encodings: OBJ always, an STL that
 *  is not the binary layout, a PLY whose header says `format ascii`. */
export function isAsciiModel(format: ModelFormat, bytes: ArrayBuffer): boolean {
  switch (format) {
    case "obj":
      return true;
    case "glb":
      return false;
    case "stl": {
      if (bytes.byteLength < 84) return true;
      const declared = new DataView(bytes).getUint32(80, true);
      return 84 + declared * 50 !== bytes.byteLength;
    }
    case "ply": {
      // The whole header (`checkPly` allows 64 KiB of it, and comments may come
      // before the format line): a short window would let a text file past the
      // text cap by pushing its `format ascii` line out of sight.
      const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 65536));
      let text = "";
      for (let i = 0; i < head.length; i++) text += String.fromCharCode(head[i]);
      const end = text.search(/(^|\n)end_header\r?\n/);
      return /^format\s+ascii\b/m.test(end < 0 ? text : text.slice(0, end));
    }
  }
}
