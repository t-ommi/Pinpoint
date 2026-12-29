// Typed API errors (design "API error model"). Route code throws these; `toErrorResponse` in
// http.ts turns them into `{ error: { code, message, fields? } }` responses. Messages are fixed
// strings, so no input, SQL, token or environment value can reach a response body (Req 31.7).
import type { FeedbackDTO } from "@pinpoint/shared";

/** Every `error.code` an API response can carry; `internal` is the generic 500. */
export const API_ERROR_CODES = [
  "payload_too_large",
  "origin_not_allowed",
  "unauthorized",
  "validation_failed",
  "invalid_page_url",
  "page_origin_not_allowed",
  "invalid_anchor",
  "invalid_area",
  "invalid_group",
  "not_found",
  "forbidden",
  "project_archived",
  "status_conflict",
  "version_conflict",
  "markup_conflict",
  "registration_failed",
  "project_not_created",
  "invite_invalid",
  "last_owner",
  "rate_limited",
  "internal",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export class ApiError extends Error {
  /** Extra response headers, such as `Retry-After`. */
  readonly headers: Readonly<Record<string, string>> = {};

  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    readonly publicMessage: string,
    readonly fields?: readonly string[],
  ) {
    super(publicMessage);
    this.name = "ApiError";
  }
}

/** Body over 64 KB (Req 31.3). */
export class PayloadTooLarge extends ApiError {
  constructor() {
    super(413, "payload_too_large", "Request body is too large.");
  }
}

/** Widget route with an `Origin` that is not allowed, or no such Project (Req 9.4). */
export class OriginNotAllowed extends ApiError {
  constructor() {
    super(403, "origin_not_allowed", "This origin is not allowed for the project.");
  }
}

/** No valid Session or Review_Token (Req 6.10, 8.4). */
export class Unauthorized extends ApiError {
  constructor() {
    super(401, "unauthorized", "Authentication required.");
  }
}

/** Zod failure on path, query or body, with the invalid field names (Req 31.2). */
export class ValidationFailed extends ApiError {
  constructor(fields: readonly string[]) {
    super(400, "validation_failed", "Some fields are invalid.", fields);
  }
}

/** A page URL the URL_Normalizer rejects (Req 7.10). */
export class InvalidPageUrlError extends ApiError {
  constructor() {
    super(400, "invalid_page_url", "The page URL is invalid.", ["pageUrl"]);
  }
}

/** A page URL whose origin is not the Base_URL origin or an Allowed_Origins entry (Req 7.9). */
export class PageOriginNotAllowed extends ApiError {
  constructor() {
    super(400, "page_origin_not_allowed", "The page URL origin is not allowed for the project.", [
      "pageUrl",
    ]);
  }
}

/** An Anchor the Anchor_Parser rejects (Req 14.8). */
export class InvalidAnchorError extends ApiError {
  constructor() {
    super(400, "invalid_anchor", "The anchor is invalid.", ["anchor"]);
  }
}

/** An Area the Area_Parser rejects (annotation-tools Req 6.4, 12.4). */
export class InvalidAreaError extends ApiError {
  constructor() {
    super(400, "invalid_area", "The area is invalid.", ["area"]);
  }
}

/** A Group the Group parser rejects (annotation-tools Req 16.13). */
export class InvalidGroupError extends ApiError {
  constructor() {
    super(400, "invalid_group", "The group is invalid.", ["group"]);
  }
}

/** Not a member, missing Project or missing resource; one identical body for all (Req 6.5). */
export class NotFound extends ApiError {
  constructor() {
    super(404, "not_found", "Not found");
  }
}

/** Role below the operation minimum (Req 6.6). */
export class Forbidden extends ApiError {
  constructor() {
    super(403, "forbidden", "You do not have permission to do this.");
  }
}

/** A write on an archived Project, such as Feedback, Reply or Review_Token creation (Req 5.7). */
export class ProjectArchived extends ApiError {
  constructor() {
    super(409, "project_archived", "This project is archived.");
  }
}

/**
 * The Feedback Status changed between the read and the conditional write of a Status change, so
 * nothing was saved (design "Status transition").
 */
export class StatusConflict extends ApiError {
  constructor() {
    super(409, "status_conflict", "The status was changed by someone else. Reload and try again.");
  }
}

/**
 * A Content_Edit whose `expectedVersion` is not the stored Content_Version, so nothing was saved
 * (Req 9.10). The response body carries the current item DTO under `current`, so the client can
 * show the latest saved content (Req 9.12).
 */
export class VersionConflict extends ApiError {
  constructor(readonly current: unknown) {
    super(409, "version_conflict", "This item was changed elsewhere. Review it and try again.");
  }
}

/**
 * A Markup `PATCH` whose `expectedMarkupVersion` differs from the stored Markup_Version, so
 * nothing was saved (annotation-tools Req 20.7). `current` is the stored Feedback as a DTO for
 * the same principal, so it holds nothing the principal could not already read; `toErrorResponse`
 * sends it as `error.current`.
 */
export class MarkupConflict extends ApiError {
  constructor(readonly current: FeedbackDTO) {
    super(409, "markup_conflict", "Someone else changed this markup.");
  }
}

/**
 * An Invite_Link whose token matches no Invite, or whose Invite is expired, accepted or revoked.
 * One status and one body for every case, so the response does not tell them apart (Req 22.6,
 * 22.8). The status 410 is assumed (design "Invite flow").
 */
export class InviteInvalid extends ApiError {
  constructor() {
    super(410, "invite_invalid", "This invite link is invalid or has expired.");
  }
}

/** A valid Invite accepted by a User whose normalized email differs from the Invite email (Req 22.5). */
export class InviteEmailMismatch extends ApiError {
  constructor() {
    super(403, "forbidden", "This invite was sent to a different email address.");
  }
}

/** A Role change or removal that would leave the Project with zero Owners (Req 23.4). */
export class LastOwner extends ApiError {
  constructor() {
    super(409, "last_owner", "A project must keep at least one owner.");
  }
}

/**
 * More than 30 writes by one User in the rolling 60-second window (Req 31.4). `Retry-After` gives
 * the whole seconds, 1 to 60, until the next write is allowed; nothing was saved.
 */
export class RateLimited extends ApiError {
  override readonly headers: Readonly<Record<string, string>>;

  constructor(readonly retryAfterSeconds: number) {
    super(
      429,
      "rate_limited",
      `Too many changes. Try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"}.`,
    );
    this.headers = { "Retry-After": String(retryAfterSeconds) };
  }
}

/** The Project and Owner Membership transaction failed; nothing was saved (Req 5.10). */
export class ProjectNotCreated extends ApiError {
  constructor() {
    super(500, "project_not_created", "The project was not created. Please try again.");
  }
}

/**
 * Registration refused. One fixed message for every refusal, a taken email included, so the
 * response does not confirm which addresses have accounts (Req 4.3).
 */
export class RegistrationFailed extends ApiError {
  constructor() {
    super(400, "registration_failed", "We could not create an account with these details.");
  }
}
