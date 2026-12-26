import { signIn } from "@/server/auth";
import { prismaAuthStore } from "@/server/auth-core";
import { registerRoute } from "@/server/routes/auth";

export const POST = registerRoute({
  store: prismaAuthStore,
  signInWithPassword: async (email, password) => {
    // Server-side sign-in: runs `authorize`, writes the Session row and sets the cookie.
    await signIn("credentials", { email, password, redirect: false });
  },
});
