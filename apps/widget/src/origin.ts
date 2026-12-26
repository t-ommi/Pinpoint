// API origin derivation (Req 2.4, 2.5). The Widget sends every API request to the origin of the
// absolute URL in its own script `src`, so one build works against any Pinpoint_App deployment.
import type { Result } from "@pinpoint/shared";

export type ApiOriginErrorReason = "missing" | "unparseable" | "unsupported_scheme";

export interface ApiOriginError {
  readonly kind: "invalid_api_origin";
  readonly reason: ApiOriginErrorReason;
}

const fail = (reason: ApiOriginErrorReason): Result<string, ApiOriginError> => ({
  ok: false,
  error: { kind: "invalid_api_origin", reason },
});

/**
 * Returns `new URL(src).origin` when `src` is an absolute `http` or `https` URL, and an error
 * otherwise. Pure: relative URLs fail because no base URL is used.
 */
export function deriveApiOrigin(src: unknown): Result<string, ApiOriginError> {
  if (typeof src !== "string" || src.trim() === "") return fail("missing");
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return fail("unparseable");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return fail("unsupported_scheme");
  return { ok: true, value: url.origin };
}
