"use client";
// Membership list with Role change and removal (Req 23.1 to 23.4). Only rendered for Owners;
// each control is still gated by can() (Req 6.14). A change that would leave no Owner gets 409
// from the API and the row keeps its Role.
import { ROLES, can } from "@pinpoint/shared";
import type { Role } from "@pinpoint/shared";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import {
  ErrorState,
  LoadingState,
  fetchJson,
  toRequestError,
  useAnnounce,
  useRequest,
} from "@/components/ui-state";
import type { RequestError } from "@/components/ui-state";

export type MembershipItem = {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: Role;
};

const LAST_OWNER_MESSAGE = "A project must keep at least one Owner.";

function setNode(map: Map<string, HTMLButtonElement>, id: string, node: HTMLButtonElement | null) {
  if (node === null) map.delete(id);
  else map.set(id, node);
}

function actionMessage(error: RequestError): string {
  return error.code === "last_owner" ? LAST_OWNER_MESSAGE : error.message;
}

export function MembersSection({
  projectId,
  role,
  currentUserId,
}: {
  projectId: string;
  role: Role;
  currentUserId: string;
}) {
  const router = useRouter();
  const announce = useAnnounce();
  const base = `/api/projects/${encodeURIComponent(projectId)}/memberships`;
  const { state, retry } = useRequest(
    async (signal) => {
      const body = (await fetchJson(base, { signal })) as { items: MembershipItem[] };
      setItems(body.items);
      return body.items;
    },
    { immediate: true },
  );
  const [items, setItems] = useState<MembershipItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const removeButtons = useRef(new Map<string, HTMLButtonElement>());
  const confirmButtons = useRef(new Map<string, HTMLButtonElement>());
  // Set by the user's own open and cancel actions, so other renders move no focus.
  const focusTarget = useRef<{ id: string; kind: "confirm" | "opener" } | null>(null);

  // The control that had focus is replaced, so focus moves to the confirmation and, on
  // Cancel, back to that row's Remove button (Req 29.9).
  useEffect(() => {
    const target = focusTarget.current;
    focusTarget.current = null;
    if (target === null) return;
    const buttons = target.kind === "confirm" ? confirmButtons : removeButtons;
    buttons.current.get(target.id)?.focus();
  }, [confirmId]);

  const canChangeRole = can(role, "membership.changeRole");
  const canRemove = can(role, "membership.remove");

  async function changeRole(item: MembershipItem, next: Role) {
    if (next === item.role) return;
    setBusyId(item.id);
    setRowError(null);
    try {
      const updated = (await fetchJson(`${base}/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: next }),
      })) as MembershipItem;
      setItems((list) => list.map((m) => (m.id === item.id ? { ...m, role: updated.role } : m)));
      announce(`${item.name} is now ${updated.role}.`);
      if (item.userId === currentUserId) router.refresh();
    } catch (err) {
      setRowError({ id: item.id, message: actionMessage(toRequestError(err)) });
    }
    setBusyId(null);
  }

  async function remove(item: MembershipItem) {
    setBusyId(item.id);
    setRowError(null);
    try {
      await fetchJson(`${base}/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      setItems((list) => list.filter((m) => m.id !== item.id));
      setConfirmId(null);
      announce(`${item.name} was removed from the project.`);
      if (item.userId === currentUserId) router.refresh();
    } catch (err) {
      setRowError({ id: item.id, message: actionMessage(toRequestError(err)) });
    }
    setBusyId(null);
  }

  return (
    <section aria-labelledby="members-heading" className="flex flex-col gap-3">
      <h2 id="members-heading" className="text-lg font-semibold">
        Members
      </h2>
      {state.status === "loading" || state.status === "idle" ? (
        <LoadingState label="members" />
      ) : state.status === "error" ? (
        <ErrorState message={state.error.message} onRetry={() => void retry()} />
      ) : (
        <ul className="flex flex-col divide-y rounded-md border" aria-label="Members">
          {items.map((item) => {
            const selectId = `role-${item.id}`;
            const busy = busyId === item.id;
            return (
              <li key={item.id} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <Text as="p" value={item.name} className="truncate font-medium" />
                    <Text
                      as="p"
                      value={item.email}
                      className="truncate text-sm text-muted-foreground"
                    />
                  </div>
                  {canChangeRole ? (
                    <>
                      <label htmlFor={selectId} className="sr-only">
                        {`Role of ${item.name}`}
                      </label>
                      <select
                        id={selectId}
                        value={item.role}
                        disabled={busy}
                        onChange={(e) => void changeRole(item, e.target.value as Role)}
                        className="h-8 rounded-md border bg-background px-2 text-sm"
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <span className="text-sm">{item.role}</span>
                  )}
                  {canRemove && confirmId !== item.id ? (
                    <Button
                      ref={(node) => setNode(removeButtons.current, item.id, node)}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        focusTarget.current = { id: item.id, kind: "confirm" };
                        setConfirmId(item.id);
                      }}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
                {canRemove && confirmId === item.id ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm">{`Remove ${item.name} from this project?`}</span>
                    <Button
                      ref={(node) => setNode(confirmButtons.current, item.id, node)}
                      type="button"
                      variant="destructive"
                      size="sm"
                      disabled={busy}
                      onClick={() => void remove(item)}
                    >
                      Confirm removal
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        focusTarget.current = { id: item.id, kind: "opener" };
                        setConfirmId(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : null}
                {rowError?.id === item.id ? (
                  <p role="alert" className="text-sm text-destructive">
                    {rowError.message}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
