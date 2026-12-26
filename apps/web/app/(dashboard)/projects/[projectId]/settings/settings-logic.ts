// Pure helpers for the Project settings page (Req 5.4, 5.5, 5.9). No React, so tests and the
// Server Component can use them directly.
import { BaseUrlSchema, LIMITS, NameSchema, normalizeOrigin } from "@pinpoint/shared";
import type { InvalidOriginReason } from "@pinpoint/shared";

/** Widget_Snippet for a Project, with the `widget.js` URL formed from `APP_URL` (Req 5.9). */
export function widgetSnippet(appUrl: string, projectId: string): string {
  const base = appUrl.replace(/\/+$/, "");
  return `<script src="${base}/widget.js" data-project-id="${projectId}" defer></script>`;
}

export const NAME_MESSAGE = "Enter a name of 1 to 100 characters.";
export const BASE_URL_MESSAGE = "Enter an absolute http or https URL of at most 2,048 characters.";
export const ORIGIN_COUNT_MESSAGE = `Enter between ${LIMITS.allowedOrigins.min} and ${LIMITS.allowedOrigins.max} allowed origins.`;

const ORIGIN_MESSAGES: Readonly<Record<InvalidOriginReason, string>> = {
  empty: "Enter an origin, or remove this entry.",
  wildcard: "Wildcards are not allowed. Enter one exact origin.",
  not_an_origin:
    "Enter only a scheme, host and optional port, such as https://example.com, with no path, query or fragment.",
  unparseable: "Enter a valid origin, such as https://example.com.",
  unsupported_scheme: "Only http and https origins are allowed.",
};

export function originErrorMessage(reason: InvalidOriginReason): string {
  return ORIGIN_MESSAGES[reason];
}

export type SettingsValues = { name: string; baseUrl: string; allowedOrigins: readonly string[] };

export type SettingsErrors = {
  name: string | null;
  baseUrl: string | null;
  /** One entry per origin input, null when that entry is valid. */
  origins: (string | null)[];
  /** Error about the number of entries. */
  originCount: string | null;
};

export type SettingsValidation =
  | { ok: true; body: { name: string; baseUrl: string; allowedOrigins: string[] } }
  | { ok: false; errors: SettingsErrors };

/**
 * Client-side check of the settings form with the shared schemas. Any invalid field or entry
 * rejects the whole submission, with a message for each invalid entry (Req 5.5). Entries are
 * trimmed before the check; the API normalizes and deduplicates them (Req 5.4).
 */
export function validateSettings(values: SettingsValues): SettingsValidation {
  const origins = values.allowedOrigins.map((entry) => entry.trim());
  const errors: SettingsErrors = {
    name: NameSchema.safeParse(values.name).success ? null : NAME_MESSAGE,
    baseUrl: BaseUrlSchema.safeParse(values.baseUrl).success ? null : BASE_URL_MESSAGE,
    origins: origins.map((entry) => {
      const result = normalizeOrigin(entry);
      return result.ok ? null : originErrorMessage(result.error.reason);
    }),
    originCount:
      origins.length < LIMITS.allowedOrigins.min || origins.length > LIMITS.allowedOrigins.max
        ? ORIGIN_COUNT_MESSAGE
        : null,
  };
  const invalid =
    errors.name !== null ||
    errors.baseUrl !== null ||
    errors.originCount !== null ||
    errors.origins.some((e) => e !== null);
  if (invalid) return { ok: false, errors };
  return {
    ok: true,
    body: { name: values.name.trim(), baseUrl: values.baseUrl.trim(), allowedOrigins: origins },
  };
}
