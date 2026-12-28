// Review_Token issue and the Widget sign-in popup (Req 8.1, 8.8, 8.10). The popup at
// `/widget-auth` posts a `pinpoint.token` message to its opener; the Widget validates it with
// `parseWidgetTokenMessage` after checking `event.origin` and `event.source`.
import * as z from "zod";
import type { Result } from "./result";

/** Upper bound for a Review_Token string; the signed token is far shorter. */
export const MAX_REVIEW_TOKEN_LENGTH = 4096;

/** Path of the sign-in popup on the Pinpoint_App. */
export const WIDGET_AUTH_PATH = "/widget-auth";

/** `type` of the message the popup posts to the Widget. */
export const WIDGET_TOKEN_MESSAGE_TYPE = "pinpoint.token";

const ReviewTokenFields = {
  reviewToken: z.string().min(1).max(MAX_REVIEW_TOKEN_LENGTH),
  expiresAt: z.iso.datetime({ offset: true }),
};

/** Body of a successful `POST /api/projects/:projectId/review-token` (Req 8.1). */
export const ReviewTokenResponseSchema = z.strictObject(ReviewTokenFields);
export type ReviewTokenResponse = z.infer<typeof ReviewTokenResponseSchema>;

/** The message the sign-in popup posts to the Widget (Req 8.8). */
export const WidgetTokenMessageSchema = z.strictObject({
  type: z.literal(WIDGET_TOKEN_MESSAGE_TYPE),
  projectId: z.uuid(),
  ...ReviewTokenFields,
});
export type WidgetTokenMessage = z.infer<typeof WidgetTokenMessageSchema>;

/** Validates `event.data`; anything that is not a well-formed token message is rejected. */
export function parseWidgetTokenMessage(data: unknown): Result<WidgetTokenMessage, "invalid"> {
  const parsed = WidgetTokenMessageSchema.safeParse(data);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "invalid" };
}

/** `<apiOrigin>/widget-auth?projectId=<id>&origin=<hostOrigin>`. */
export function widgetAuthUrl(apiOrigin: string, projectId: string, hostOrigin: string): string {
  const url = new URL(WIDGET_AUTH_PATH, apiOrigin);
  url.search = new URLSearchParams({ projectId, origin: hostOrigin }).toString();
  return url.toString();
}
