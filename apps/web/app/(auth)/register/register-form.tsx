"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import {
  DEFAULT_SIGNED_IN_PATH,
  LOGIN_PATH,
  loginPathFor,
  safeCallbackPath,
} from "@/lib/auth-paths";

type Field = "name" | "email" | "password";

const FIELD_MESSAGES: Record<Field, string> = {
  name: "Enter a name of 1 to 100 characters.",
  email: "Enter a valid email address of at most 254 characters.",
  password: "Use a password of 8 to 128 characters.",
};

type ErrorBody = { error?: { code?: unknown; message?: unknown; fields?: unknown } };

/**
 * Registration form posting to `POST /api/auth/register`. Invalid fields get a message beside
 * them (Req 4.10); a taken email gets the generic error (Req 4.3). On any failure the name and
 * email stay and the password is cleared. On success the route has started the Session and the
 * form goes to `callbackUrl` when the page was given one, such as an Invite_Link (Req 22.4),
 * otherwise to `/projects` (Req 4.1).
 */
export function RegisterForm({ callbackUrl = DEFAULT_SIGNED_IN_PATH }: { callbackUrl?: string }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { redirectTo?: unknown };
        const target = callbackUrl === DEFAULT_SIGNED_IN_PATH ? body.redirectTo : callbackUrl;
        router.replace(safeCallbackPath(target, window.location.origin));
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as ErrorBody;
      const fields = Array.isArray(body.error?.fields) ? body.error.fields : [];
      const next: Partial<Record<Field, string>> = {};
      for (const f of fields)
        if (f in FIELD_MESSAGES) next[f as Field] = FIELD_MESSAGES[f as Field];
      if (Object.keys(next).length > 0) setFieldErrors(next);
      else if (body.error?.code === "registration_failed" && typeof body.error.message === "string")
        setFormError(body.error.message);
      else setFormError("Something went wrong. Try again.");
    } catch {
      setFormError("Could not reach the server. Check your connection and try again.");
    }
    setPassword("");
    setPending(false);
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">Create your Pinpoint account</h1>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <FormField
          name="name"
          label="Name"
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={fieldErrors.name}
        />
        <FormField
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
        />
        <FormField
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldErrors.password}
        />
        <p role="alert" aria-live="polite" className="min-h-5 text-sm text-destructive">
          {formError}
        </p>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating account…" : "Create account"}
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          href={callbackUrl === DEFAULT_SIGNED_IN_PATH ? LOGIN_PATH : loginPathFor(callbackUrl)}
          className="text-primary underline-offset-4 hover:underline"
        >
          Sign in
        </Link>
      </p>
    </main>
  );
}
