// Why a model could not be shown. The core never carries display text: a host
// maps the code to its own string (`modelView.error.<code>`).

export type ModelErrorCode =
  | "no_webgl"
  | "parse_failed"
  | "compressed_glb"
  | "empty"
  | "too_large";

export class ModelError extends Error {
  readonly code: ModelErrorCode;
  /** The loader's own message or the offending extension, for a log line. */
  detail?: string;
  /** `too_large` only: the model's triangle count and the limit it broke. */
  triangles?: number;
  limit?: number;

  constructor(code: ModelErrorCode, extra: { detail?: string; triangles?: number; limit?: number } = {}) {
    super(extra.detail ? `${code}: ${extra.detail}` : code);
    this.name = "ModelError";
    this.code = code;
    this.detail = extra.detail;
    this.triangles = extra.triangles;
    this.limit = extra.limit;
  }
}
