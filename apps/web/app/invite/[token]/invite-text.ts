// Shared by the Server Component page and the client accept control. Kept out of the
// "use client" module so the server reads the string itself, not a client reference.

/** The one message for every missing, expired, accepted or revoked Invite (Req 22.6). */
export const INVALID_INVITE_TEXT = "This invite link is invalid or has expired.";
