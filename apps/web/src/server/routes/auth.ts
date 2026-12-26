// `POST /api/auth/register` (design "Route handlers"; Req 4.1, 4.2, 4.3, 4.8, 4.10).
//
// Validation is `RegisterInput` (name trimmed 1..100, normalized email, password 8..128); an
// invalid field gives 400 with the field names. A taken email gives the generic
// `registration_failed` error. On success the User is signed in through Auth.js, which sets the
// session cookie, and the response names `/projects` as the next page. The password is only
// passed to the hasher and to the sign-in call; it is never logged or returned (Req 4.2).
import { RegisterInput } from "@pinpoint/shared";
import { registerUser } from "../auth-core";
import type { AuthStore } from "../auth-core";
import { Forbidden } from "../errors";
import { defaultRouteDeps, defineRoute, json, sessionAllowed } from "../http";
import type { RouteDeps, RouteHandler } from "../http";
import type { PasswordHasher } from "../password";

export type RegisterDeps = {
  store: AuthStore;
  hasher?: PasswordHasher;
  /** Starts a Session for the new User (sets the cookie). */
  signInWithPassword: (email: string, password: string) => Promise<void>;
};

export const REGISTER_REDIRECT = "/projects";

export function registerRoute(
  deps: RegisterDeps,
  routeDeps: Partial<RouteDeps> = {},
): RouteHandler {
  const appUrl = routeDeps.appUrl ?? defaultRouteDeps.appUrl;
  return defineRoute(
    {
      auth: "none",
      body: RegisterInput,
      handler: async ({ req, body }) => {
        // A form on another site must not create an account and sign the browser into it.
        if (!sessionAllowed(req.headers.get("origin"), appUrl())) throw new Forbidden();
        const user = await registerUser(body, deps.store, deps.hasher);
        await deps.signInWithPassword(body.email, body.password);
        return json({ user, redirectTo: REGISTER_REDIRECT }, { status: 201 });
      },
    },
    routeDeps,
  );
}
