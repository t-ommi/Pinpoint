"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { FormEvent } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { registerPathFor } from "@/lib/auth-paths";
import { signInWithPassword } from "@/server/auth-actions";

/** True for Next's internal redirect and not-found errors, which `unstable_rethrow` rethrows. */
function isNavigationSignal(err: unknown): boolean {
  try {
    unstable_rethrow(err);
    return false;
  } catch {
    return true;
  }
}

/**
 * Sign-in form. On failure it shows the generic message, keeps the email and clears the
 * password (Req 4.5). On success the Server Action redirects (Req 4.4, 4.7).
 */
export function LoginForm({ callbackUrl }: { callbackUrl: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      try {
        const result = await signInWithPassword({ email, password, callbackUrl });
        // Reached only on failure; success redirects.
        setError(result.error);
      } catch (err) {
        // A successful sign-in rejects the action promise with Next's redirect signal after the
        // router has started navigating; that is not an error to show.
        if (isNavigationSignal(err)) return;
        setError("Something went wrong. Try again.");
      }
      setPassword("");
    });
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-6 p-6">
      <h1 className="text-2xl font-semibold">Sign in to Pinpoint</h1>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <FormField
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <FormField
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <p role="alert" aria-live="polite" className="min-h-5 text-sm text-destructive">
          {error}
        </p>
        <Button type="submit" disabled={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <p className="text-sm text-muted-foreground">
        No account yet?{" "}
        <Link
          href={registerPathFor(callbackUrl)}
          className="text-primary underline-offset-4 hover:underline"
        >
          Create one
        </Link>
      </p>
    </main>
  );
}
