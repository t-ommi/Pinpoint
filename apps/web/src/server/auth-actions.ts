"use server";
// Server Actions for sign-in and sign-out (Req 4.4 to 4.7).
//
// Server Action arguments come from the browser, so every value is checked here. Next.js only
// runs Server Actions for same-origin requests (it compares `Origin` with the host), which keeps
// another site from signing a browser in or out.
import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import { LOGIN_PATH, safeCallbackPath } from "@/lib/auth-paths";
import { signIn, signOut } from "./auth";
import { getEnv } from "./env";

// The one message for an unknown email and a wrong password (Req 4.5). Not exported: a
// "use server" module may only export async functions.
const SIGN_IN_FAILED_MESSAGE = "Incorrect email or password.";

export type SignInResult = { error: string };

/**
 * Signs in with email and password and redirects to the return path when it is a relative path
 * on the app origin, otherwise to `/projects` (Req 4.4, 4.7). On failure it returns the generic
 * message and starts no Session (Req 4.5).
 */
export async function signInWithPassword(input: {
  email: unknown;
  password: unknown;
  callbackUrl: unknown;
}): Promise<SignInResult> {
  const email = typeof input.email === "string" ? input.email : "";
  const password = typeof input.password === "string" ? input.password : "";
  const target = safeCallbackPath(input.callbackUrl, getEnv().APP_URL);
  try {
    // `authorize` normalizes the email, checks the password and the `jwt` callback writes the
    // Session row; Auth.js sets the cookie through `next/headers`.
    await signIn("credentials", { email, password, redirect: false });
  } catch (err) {
    // CredentialsSignin and other Auth.js errors give the same generic message.
    if (err instanceof AuthError) return { error: SIGN_IN_FAILED_MESSAGE };
    throw err;
  }
  redirect(target);
}

/** Ends the Session (deletes its row and the cookie) and goes to `/login` (Req 4.6). */
export async function signOutAction(): Promise<void> {
  await signOut({ redirect: false });
  redirect(LOGIN_PATH);
}
