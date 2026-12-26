"use client";
// Invite form and pending Invite list (Req 22.1, 22.2, 22.8, 22.9). The Invite_Link appears only
// after creation, from the creation response, with a copy button. The pending list shows email,
// Role and expiry time, never a token or link.
import { can } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { useRef, useState } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  fetchJson,
  toRequestError,
  useAnnounce,
  useRequest,
} from "@/components/ui-state";

import { CopyButton } from "./copy-button";

export type InviteItem = { id: string; email: string; role: Role; expiresAt: string };
type CreatedInvite = InviteItem & { inviteLink: string };

const INVITE_ROLES = ["Member", "Reviewer"] as const satisfies readonly Role[];
const EMAIL_MESSAGE = "Enter a valid email address of at most 254 characters.";

const formatExpiry = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Drops any field besides the ones the list shows. */
const toItem = ({ id, email, role, expiresAt }: InviteItem): InviteItem => ({
  id,
  email,
  role,
  expiresAt,
});

export function InvitesSection({ projectId, role }: { projectId: string; role: Role }) {
  const announce = useAnnounce();
  const base = `/api/projects/${encodeURIComponent(projectId)}/invites`;
  const [items, setItems] = useState<InviteItem[]>([]);
  const list = useRequest(
    async (signal) => {
      const body = (await fetchJson(base, { signal })) as { items: InviteItem[] };
      setItems(body.items.map(toItem));
      return null;
    },
    { immediate: can(role, "invite.list") },
  );

  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<(typeof INVITE_ROLES)[number]>("Member");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<{ id: string; message: string } | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setEmailError(null);
    setFormError(null);
    setCreated(null);
    setPending(true);
    try {
      const invite = (await fetchJson(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, role: inviteRole }),
      })) as CreatedInvite;
      setCreated(invite);
      setItems((list) => [...list.filter((i) => i.id !== invite.id), toItem(invite)]);
      setEmail("");
      announce(`Invite created for ${invite.email}. Copy the invite link and send it to them.`);
    } catch (err) {
      const error = toRequestError(err);
      if (error.kind === "validation" && error.fields.includes("email")) {
        setEmailError(EMAIL_MESSAGE);
      } else {
        setFormError(error.message);
      }
    }
    setPending(false);
  }

  async function revoke(item: InviteItem) {
    setRevokingId(item.id);
    setRevokeError(null);
    try {
      await fetchJson(`${base}/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      setItems((list) => list.filter((i) => i.id !== item.id));
      if (created?.id === item.id) setCreated(null);
      announce(`Invite for ${item.email} revoked.`);
    } catch (err) {
      setRevokeError({ id: item.id, message: toRequestError(err).message });
    }
    setRevokingId(null);
  }

  if (!can(role, "invite.create") && !can(role, "invite.list")) return null;

  return (
    <section aria-labelledby="invites-heading" className="flex flex-col gap-4">
      <h2 id="invites-heading" className="text-lg font-semibold">
        Invites
      </h2>
      {can(role, "invite.create") ? (
        <form onSubmit={onCreate} noValidate className="flex flex-col gap-3">
          <FormField
            name="inviteEmail"
            label="Email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={emailError}
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor="field-inviteRole" className="text-sm font-medium">
              Role
            </label>
            <select
              id="field-inviteRole"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as (typeof INVITE_ROLES)[number])}
              className="h-9 self-start rounded-md border bg-background px-2 text-sm"
            >
              {INVITE_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          {formError !== null ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <Button type="submit" disabled={pending} className="self-start">
            {pending ? "Creating…" : "Create invite"}
          </Button>
        </form>
      ) : null}
      {created !== null ? (
        <div className="flex flex-col gap-2 rounded-md border p-3" data-testid="created-invite">
          <p className="text-sm wrap-anywhere">
            {`Invite link for ${created.email}. It is shown only once; copy it now.`}
          </p>
          <label htmlFor="invite-link" className="sr-only">
            Invite link
          </label>
          <Input
            id="invite-link"
            ref={linkRef}
            readOnly
            value={created.inviteLink}
            onFocus={(e) => e.currentTarget.select()}
          />
          <CopyButton
            text={created.inviteLink}
            targetRef={linkRef}
            label="Copy invite link"
            copiedMessage="Invite link copied."
          />
        </div>
      ) : null}
      {can(role, "invite.list") ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-base font-medium">Pending invites</h3>
          {list.state.status === "loading" || list.state.status === "idle" ? (
            <LoadingState label="invites" />
          ) : list.state.status === "error" ? (
            <ErrorState message={list.state.error.message} onRetry={() => void list.retry()} />
          ) : items.length === 0 ? (
            <EmptyState itemType="pending invites" role={role} />
          ) : (
            <ul className="flex flex-col divide-y rounded-md border" aria-label="Pending invites">
              {items.map((item) => (
                <li key={item.id} className="flex flex-col gap-1 p-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <Text as="p" value={item.email} className="truncate font-medium" />
                      <p className="text-sm text-muted-foreground">
                        {`${item.role} · Expires ${formatExpiry(item.expiresAt)}`}
                      </p>
                    </div>
                    {can(role, "invite.revoke") ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={revokingId === item.id}
                        onClick={() => void revoke(item)}
                        aria-label={`Revoke invite for ${item.email}`}
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </div>
                  {revokeError?.id === item.id ? (
                    <p role="alert" className="text-sm text-destructive">
                      {revokeError.message}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
