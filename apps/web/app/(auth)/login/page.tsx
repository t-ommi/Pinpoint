import type { Metadata } from "next";

import { CALLBACK_PARAM, safeCallbackPath } from "@/lib/auth-paths";
import { getEnv } from "@/server/env";

import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · Pinpoint" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams)[CALLBACK_PARAM];
  // Checked here for the form and again in the Server Action, which never trusts the client.
  const callbackUrl = safeCallbackPath(typeof raw === "string" ? raw : null, getEnv().APP_URL);
  return <LoginForm callbackUrl={callbackUrl} />;
}
