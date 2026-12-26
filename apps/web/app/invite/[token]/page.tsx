// Invite_Link page (design "Invite flow"; Req 22.4, 22.6, 22.11).
//
// A signed-out visitor goes to `/login` with this page as the return path, so after signing in
// (or registering from the sign-in page) they come back here; nothing is created (Req 22.4).
// A signed-in User sees the Project name, the Invite Role and an accept control; the Membership
// is created only when they select it (Req 22.11). Every invalid Invite shows the same message
// (Req 22.6). All text is rendered by React, so names are never interpreted as HTML.
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { Text } from "@/components/text";
import { loginPathFor } from "@/lib/auth-paths";
import { getCurrentUser } from "@/server/auth";
import { InviteInvalid } from "@/server/errors";
import { prismaInviteRepo, showInvite } from "@/server/services/invites";
import type { InvitePreviewDTO } from "@/server/services/invites";

import { AcceptInvite } from "./accept-invite";
import { INVALID_INVITE_TEXT } from "./invite-text";

export const metadata: Metadata = {
  title: "Project invite · Pinpoint",
  // The path carries a credential; keep it out of search indexes and Referer headers.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const user = await getCurrentUser();
  if (user === null) redirect(loginPathFor(`/invite/${encodeURIComponent(token)}`));

  let preview: InvitePreviewDTO | null = null;
  try {
    preview = await showInvite(prismaInviteRepo, token, new Date());
  } catch (err) {
    if (!(err instanceof InviteInvalid)) throw err;
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Project invite</h1>
      {preview === null ? (
        <p role="alert" className="text-sm text-destructive">
          {INVALID_INVITE_TEXT}
        </p>
      ) : (
        <>
          <p>
            You are invited to join <Text as="strong" value={preview.projectName} /> as{" "}
            <strong>{preview.role}</strong>.
          </p>
          <p className="text-sm text-muted-foreground">
            Signed in as <Text value={user.email} />
          </p>
          <AcceptInvite token={token} />
        </>
      )}
    </main>
  );
}
