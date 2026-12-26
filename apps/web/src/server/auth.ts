// Auth.js (next-auth 5.0.0-beta.32) configuration (design "Dashboard sessions"; Req 4.4, 4.6,
// 4.12).
//
// - Credentials provider with `session.strategy = "jwt"`; Credentials does not support database
//   sessions. `maxAge` is 30 days.
// - The `jwt` callback runs with `user` only at sign-in. It writes a `Session` row and puts its
//   `sid` into the token. `events.signOut` receives the decoded token and deletes that row.
// - `getCurrentUser()` is the authoritative check: it decodes the cookie with `auth()` and then
//   requires an active `Session` row, so a signed-out or expired Session is unauthenticated.
//
// The config is built lazily (`NextAuth(() => config)`) so importing this module does not read
// the environment. `trustHost` is on because the app runs behind Vercel's proxy and `next
// start`; redirects are still limited to the APP_URL origin by the `redirect` callback.
import NextAuth from "next-auth";
import { cache } from "react";
import type { NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import {
  SESSION_MAX_AGE_SECONDS,
  authorizeCredentials,
  endSession,
  prismaAuthStore,
  resolveCurrentUser,
  startSession,
} from "./auth-core";
import type { AuthStore, AuthUser } from "./auth-core";
import { getEnv } from "./env";

declare module "next-auth" {
  interface Session {
    /** The Session row key for this sign-in. Not a credential on its own. */
    sid?: string;
  }
}

/** Callback URLs stay on the APP_URL origin; anything else goes to `/projects`. */
export function authRedirect(url: string, appUrl: string): string {
  const appOrigin = new URL(appUrl).origin;
  if (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\")) {
    const resolved = new URL(url, appOrigin);
    if (resolved.origin === appOrigin) return resolved.toString();
  } else if (URL.canParse(url) && new URL(url).origin === appOrigin) {
    return url;
  }
  return `${appOrigin}/projects`;
}

export function buildAuthConfig(store: AuthStore = prismaAuthStore): NextAuthConfig {
  const env = getEnv();
  return {
    secret: env.AUTH_SECRET,
    trustHost: true,
    session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
    jwt: { maxAge: SESSION_MAX_AGE_SECONDS },
    pages: { signIn: "/login", error: "/login" },
    providers: [
      Credentials({
        credentials: { email: {}, password: {} },
        authorize: (credentials) => authorizeCredentials(credentials, store),
      }),
    ],
    callbacks: {
      jwt: async ({ token, user }) => {
        // `user` is the `authorize` result and is present only on sign-in.
        if (user?.id !== undefined) {
          const { sid } = await startSession(user.id, new Date(), store);
          token.sub = user.id;
          token.sid = sid;
        }
        return token;
      },
      session: ({ session, token }) => {
        if (typeof token.sub === "string") session.user.id = token.sub;
        if (typeof token.sid === "string") session.sid = token.sid;
        return session;
      },
      redirect: ({ url }) => authRedirect(url, env.APP_URL),
    },
    events: {
      signOut: async (message) => {
        // With the jwt strategy the message carries the decoded token (or null).
        if ("token" in message) await endSession(message.token?.sid, store);
      },
    },
  };
}

export const { handlers, auth, signIn, signOut } = NextAuth(() => buildAuthConfig());

/**
 * The signed-in User, or null when there is no valid cookie or its Session row was deleted at
 * sign-out or has expired (Req 4.12). Use in Server Components, Server Actions and route
 * handlers. React `cache` dedupes the lookup within one server render, so a layout and its page
 * share one Session read.
 */
export const getCurrentUser = cache(async (): Promise<AuthUser | null> => {
  const session = await auth();
  if (session === null) return null;
  return resolveCurrentUser(
    { userId: session.user?.id, sid: session.sid },
    new Date(),
    prismaAuthStore,
  );
});
