// Authoritative check for every Dashboard route (design "Route protection"; Req 4.7, 4.12).
//
// `proxy.ts` only checks that a session cookie exists. Here `getCurrentUser()` verifies the
// cookie and requires an active Session row, so an expired or signed-out Session is sent to
// `/login` with the requested route as `callbackUrl`. Reading the cookie makes every Dashboard
// page render per request.
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { LiveRegionProvider } from "@/components/ui-state/live-region";
import { REQUEST_PATH_HEADER, loginPathFor } from "@/lib/auth-paths";
import { signOutAction } from "@/server/auth-actions";
import { getCurrentUser } from "@/server/auth";

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await getCurrentUser();
  if (user === null) {
    // Set by proxy.ts for matched paths; `/login` validates it with safeCallbackPath.
    redirect(loginPathFor((await headers()).get(REQUEST_PATH_HEADER)));
  }
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b">
        <nav className="mx-auto flex w-full max-w-5xl items-center gap-4 px-6 py-3">
          <Link href="/projects" className="font-semibold">
            Pinpoint
          </Link>
          <Link href="/projects" className="text-sm text-muted-foreground hover:text-foreground">
            Projects
          </Link>
          <span className="ml-auto truncate text-sm text-muted-foreground">{user.name}</span>
          <Link href="/account" className="text-sm text-muted-foreground hover:text-foreground">
            Account
          </Link>
          <form action={signOutAction}>
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 p-6">
        <LiveRegionProvider>{children}</LiveRegionProvider>
      </main>
    </div>
  );
}
