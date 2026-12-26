"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";
import { loginPathFor } from "@/lib/auth-paths";

const NAME_MESSAGE = "Enter a name of 1 to 100 characters.";

/**
 * Account form sending `PATCH /api/account`. A saved name is shown on the page and in the
 * header (Req 4.9). An invalid name keeps the stored name and shows a message beside the field
 * (Req 4.11).
 */
export function AccountForm({ initialName, email }: { initialName: string; email: string }) {
  const router = useRouter();
  const [savedName, setSavedName] = useState(initialName);
  const [name, setName] = useState(initialName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setNameError(null);
    setFormError(null);
    setStatus(null);
    try {
      const res = await fetch("/api/account", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        user?: { name?: unknown };
        error?: { code?: unknown; fields?: unknown };
      };
      if (res.ok && typeof body.user?.name === "string") {
        setSavedName(body.user.name);
        setName(body.user.name);
        setStatus("Name saved.");
        router.refresh();
      } else if (res.status === 401) {
        router.replace(loginPathFor("/account"));
      } else if (
        body.error?.code === "validation_failed" &&
        Array.isArray(body.error.fields) &&
        body.error.fields.includes("name")
      ) {
        setNameError(NAME_MESSAGE);
      } else {
        setFormError("Something went wrong. Try again.");
      }
    } catch {
      setFormError("Could not reach the server. Check your connection and try again.");
    }
    setPending(false);
  }

  return (
    <div className="flex flex-col gap-6">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Name</dt>
        <Text as="dd" data-testid="account-name" value={savedName} className="break-words" />
        <dt className="text-muted-foreground">Email</dt>
        <Text as="dd" value={email} className="break-words" />
      </dl>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <FormField
          name="name"
          label="Name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={nameError}
        />
        <p role="status" aria-live="polite" className="min-h-5 text-sm">
          {formError === null ? status : <span className="text-destructive">{formError}</span>}
        </p>
        <Button type="submit" disabled={pending} className="self-start">
          {pending ? "Saving…" : "Save"}
        </Button>
      </form>
    </div>
  );
}
