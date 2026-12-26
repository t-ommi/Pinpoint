"use client";

// Accept control of the Invite_Link page (Req 22.3, 22.5, 22.6, 22.11). Nothing is sent until
// the User selects the button. On success the User goes to the Project in the Dashboard.
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { loginPathFor } from "@/lib/auth-paths";

import { INVALID_INVITE_TEXT } from "./invite-text";

type Failure = "invalid" | "email_mismatch" | "failed";

const FAILURE_TEXT: Record<Failure, string> = {
  invalid: INVALID_INVITE_TEXT,
  email_mismatch:
    "This invite was sent to a different email address. Sign in with that address to accept it.",
  failed: "The invite could not be accepted. Try again.",
};

export function AcceptInvite({ token }: { token: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const invitePath = `/invite/${encodeURIComponent(token)}`;

  async function accept() {
    setPending(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/invites/${encodeURIComponent(token)}/accept`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) {
        const body = (await res.json().catch(() => null)) as { projectId?: unknown } | null;
        if (typeof body?.projectId === "string") {
          router.push(`/projects/${encodeURIComponent(body.projectId)}`);
          return;
        }
        setFailure("failed");
      } else if (res.status === 401) {
        router.push(loginPathFor(invitePath));
        return;
      } else if (res.status === 410) {
        setFailure("invalid");
      } else if (res.status === 403) {
        setFailure("email_mismatch");
      } else {
        setFailure("failed");
      }
    } catch {
      setFailure("failed");
    }
    setPending(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-destructive">
        {failure === null ? null : FAILURE_TEXT[failure]}
      </p>
      <Button type="button" onClick={accept} disabled={pending || failure === "invalid"}>
        {pending ? "Accepting…" : "Accept invite"}
      </Button>
    </div>
  );
}
