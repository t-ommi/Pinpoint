import type { Metadata } from "next";

import { CALLBACK_PARAM, safeCallbackPath } from "@/lib/auth-paths";
import { getEnv } from "@/server/env";

import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Create account · Pinpoint" };

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams)[CALLBACK_PARAM];
  // A safe relative path, such as an Invite_Link, to return to after registering (Req 22.4).
  const callbackUrl = safeCallbackPath(typeof raw === "string" ? raw : null, getEnv().APP_URL);
  return <RegisterForm callbackUrl={callbackUrl} />;
}
