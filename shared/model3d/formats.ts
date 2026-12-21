// The 3D formats the model viewer opens, by file name. Kept free of `three`
// on purpose: the desktop's file-type table and the phone's viewer routing sit
// in the startup chunks and import THIS file, never `index.ts` (which pulls the
// loaders and the renderer in).

export type ModelFormat = "stl" | "obj" | "ply" | "glb" | "3mf";

/** Lower-case, with the dot — the shape `FileEntry.extension` has. */
export const MODEL_EXTENSIONS: readonly string[] = [".stl", ".obj", ".ply", ".glb", ".3mf"];

/** The format a file name says it is (extension, case-insensitive), or null.
 *  `.gltf` is deliberately not one: it points at separate buffers. */
export function modelFormatOf(name: string): ModelFormat | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  switch (ext) {
    case "stl":
    case "obj":
    case "ply":
    case "glb":
    case "3mf":
      return ext;
    default:
      return null;
  }
}

/** Format a length in model units with at most 4 significant digits and no
 *  trailing zeros ("12.35", "0.0012", "12350"). A non-finite value is "—". */
export function formatLength(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const rounded = Number(n.toPrecision(4));
  if (rounded === 0) return "0";
  return String(rounded);
}
