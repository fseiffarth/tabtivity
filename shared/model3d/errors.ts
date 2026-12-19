// Why a model could not be shown. The core never carries display text: a host
// maps the code to its own string (`modelView.error.<code>`).

export type ModelErrorCode =
  | "no_webgl"
  | "parse_failed"
  | "compressed_glb"
  | "empty"
  | "too_large"
  | "context_lost";

export class ModelError extends Error {
  readonly code: ModelErrorCode;
  /** Plain text for a log line or a tooltip: the loader's message or the
   *  offending extension, control characters dropped, at most 200 characters.
   *  A file can put its own words in a loader's message, so a host shows this
   *  only as text, never as markup. */
  detail?: string;
  /** `too_large` by triangle count: the model's count and the limit it broke. */
  triangles?: number;
  limit?: number;
  /** `too_large` by file size: the file's bytes and the cap it broke. */
  bytes?: number;
  byteLimit?: number;

  constructor(
    code: ModelErrorCode,
    extra: { detail?: string; triangles?: number; limit?: number; bytes?: number; byteLimit?: number } = {},
  ) {
    const detail = extra.detail === undefined ? undefined : cleanDetail(extra.detail);
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ModelError";
    this.code = code;
    this.detail = detail;
    this.triangles = extra.triangles;
    this.limit = extra.limit;
    this.bytes = extra.bytes;
    this.byteLimit = extra.byteLimit;
  }
}

export const MAX_DETAIL_CHARS = 200;

/** Plain text, one line, at most `MAX_DETAIL_CHARS` characters. */
export function cleanDetail(text: string): string {
  const plain = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return plain.length > MAX_DETAIL_CHARS ? `${plain.slice(0, MAX_DETAIL_CHARS - 1)}…` : plain;
}
