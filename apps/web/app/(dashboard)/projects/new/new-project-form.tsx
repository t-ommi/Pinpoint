"use client";

import { CreateProjectInput, fieldErrors } from "@pinpoint/shared";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";

type Field = "name" | "baseUrl";

const FIELD_MESSAGES: Record<Field, string> = {
  name: "Enter a name of 1 to 100 characters.",
  baseUrl: "Enter an absolute http or https URL of at most 2,048 characters.",
};

const NOT_CREATED_MESSAGE = "The project was not created. Please try again.";
const UNREACHABLE_MESSAGE = "Could not reach the server. Check your connection and try again.";

type ErrorBody = { error?: { code?: unknown; message?: unknown; fields?: unknown } };

/** Messages for the invalid fields in `names`; other names are ignored. */
function messagesFor(names: readonly unknown[]): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {};
  for (const n of names) if (n === "name" || n === "baseUrl") out[n] = FIELD_MESSAGES[n];
  return out;
}

/**
 * New project form posting to `POST /api/projects`. Invalid fields get a message beside them and
 * a failed creation gets a form message; in both cases the entered values stay (Req 5.3, 5.10).
 * On success the browser goes to the new Project's overview.
 */
export function NewProjectForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrors({});
    setFormError(null);

    // The same schema as the API, so obvious mistakes are shown without a request.
    const parsed = CreateProjectInput.safeParse({ name, baseUrl });
    if (!parsed.success) {
      setErrors(messagesFor(fieldErrors(parsed.error)));
      return;
    }

    setPending(true);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const body = (await res.json().catch(() => ({}))) as ErrorBody & { id?: unknown };
      if (res.ok && typeof body.id === "string") {
        router.push(`/projects/${encodeURIComponent(body.id)}`);
        router.refresh();
        return;
      }
      const fieldMessages = messagesFor(Array.isArray(body.error?.fields) ? body.error.fields : []);
      if (Object.keys(fieldMessages).length > 0) setErrors(fieldMessages);
      else setFormError(NOT_CREATED_MESSAGE);
    } catch {
      setFormError(UNREACHABLE_MESSAGE);
    }
    setPending(false);
  }

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <FormField
        name="name"
        label="Project name"
        autoComplete="off"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.name}
      />
      <FormField
        name="baseUrl"
        label="Base URL"
        type="url"
        inputMode="url"
        autoComplete="url"
        placeholder="https://example.com"
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
        error={errors.baseUrl}
      />
      <p role="alert" aria-live="polite" className="min-h-5 text-sm text-destructive">
        {formError}
      </p>
      <Button type="submit" disabled={pending}>
        {pending ? "Creating project…" : "Create project"}
      </Button>
    </form>
  );
}
