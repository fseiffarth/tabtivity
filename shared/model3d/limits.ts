// What a host lets the viewer open. A model file is untrusted input, so the
// caps are the core's, not each host's: both call these.

import type { ModelFormat } from "./formats";
import { isBinaryStl, parsePlyHeader } from "./preflight";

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

/** The most bytes a 3MF's model parts may unpack to (its XML): 512 MiB on the
 *  desktop, 128 MiB on the phone. The file itself gets the binary cap. */
export function modelUnpackedCap(host: ModelHost): number {
  return host === "phone" ? 128 * MIB : 512 * MIB;
}

/** Whether these bytes are one of the text encodings: OBJ always, an STL that
 *  is not the binary layout, a PLY whose header says `format ascii`. */
export function isAsciiModel(format: ModelFormat, bytes: ArrayBuffer): boolean {
  switch (format) {
    case "obj":
      return true;
    case "glb":
    case "3mf":
      // 3MF is a ZIP: its XML has its own budget (`modelUnpackedCap`).
      return false;
    case "stl":
      // The loader's own rule (`isBinaryStl`), so the cap and the parser agree.
      return bytes.byteLength < 84 || !isBinaryStl(bytes);
    case "ply":
      // From the same header read the preflight and the loader's rules use; a
      // header that does not read is text as far as the cap goes (it is refused
      // right after).
      try {
        return parsePlyHeader(bytes).format === "ascii";
      } catch {
        return true;
      }
  }
}
