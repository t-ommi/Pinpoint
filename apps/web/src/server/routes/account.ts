// `PATCH /api/account` (design "Route handlers"; Req 4.9, 4.11).
//
// Session only: a Review_Token is scoped to one Project and cannot change the account. The
// pipeline in `defineRoute` already ignores cookies on cross-origin requests (Req 9.8), so only
// the Pinpoint_App itself can call this. The name is validated by `UpdateAccountInput` (1 to 100
// characters after trimming); an invalid name gives 400 with `fields: ["name"]` and no write.
import { UpdateAccountInput } from "@pinpoint/shared";
import type { AuthUser } from "../auth-core";
import { Unauthorized } from "../errors";
import { defineRoute, json } from "../http";
import type { RouteDeps, RouteHandler } from "../http";

export type AccountStore = {
  /** Sets the name and returns the updated User, or null when the User no longer exists. */
  updateName: (userId: string, name: string) => Promise<AuthUser | null>;
};

export const prismaAccountStore: AccountStore = {
  updateName: async (userId, name) => {
    const { prisma } = await import("../db");
    const { count } = await prisma.user.updateMany({ where: { id: userId }, data: { name } });
    if (count === 0) return null;
    return prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true },
    });
  },
};

export function accountRoute(
  store: AccountStore = prismaAccountStore,
  routeDeps: Partial<RouteDeps> = {},
): RouteHandler {
  return defineRoute(
    {
      body: UpdateAccountInput,
      handler: async ({ principal, body }) => {
        if (principal.via !== "session") throw new Unauthorized();
        const user = await store.updateName(principal.userId, body.name);
        if (user === null) throw new Unauthorized();
        return json({ user });
      },
    },
    routeDeps,
  );
}
