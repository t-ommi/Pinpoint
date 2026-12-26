// Typed API errors (design "API error model"). Route code throws these; `toErrorResponse` in
// http.ts turns them into `{ error: { code, message, fields? } }` responses. Messages are fixed
// strings, so no input, SQL, token or environment value can reach a response body (Req 31.7).

export type ApiErrorCode =
  | "payload_too_large"
  | "origin_not_allowed"
  | "unauthorized"
  | "validation_failed"
  | "not_found"
  | "forbidden"
  | "internal";

export class ApiError extends Error {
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
