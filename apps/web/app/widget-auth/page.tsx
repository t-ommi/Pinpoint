// Sign-in popup opened by the Widget (design "Widget runtime flow"; Req 8.8, 8.9).
//
// A signed-out visitor goes to `/login` and comes back here with the same query. For a signed-in
// User, `decideWidgetAuth` checks Membership and that `origin` is allowed for the Project. Only
// then does the page render the client part, which requests a Review_Token and posts it to
// `window.opener` with `origin` as the exact target. A disallowed origin gets an error and no
// token (Req 8.9).
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { loginPathFor } from "@/lib/auth-paths";
import { getCurrentUser } from "@/server/auth";
import { decideWidgetAuth } from "@/server/widget-auth";
import type { WidgetAuthDecision } from "@/server/widget-auth";

import { WidgetAuthClient } from "./widget-auth-client";

export const metadata: Metadata = { title: "Sign in to review · Pinpoint" };

type SearchParams = Record<string, string | string[] | undefined>;

const ERRORS: Record<Exclude<WidgetAuthDecision["kind"], "ok">, string> = {
  invalid_request: "This sign-in link is incomplete. Start sign-in again from the website.",
  not_found: "Project not found, or you are not a member of it.",
  origin_not_allowed: "This website origin is not allowed for the Pinpoint project.",
  archived: "This project is archived and no longer accepts feedback.",
};

/** `/widget-auth?projectId=…&origin=…` with only the two known parameters. */
function returnPath(params: SearchParams): string {
  const query = new URLSearchParams();
  for (const name of ["projectId", "origin"] as const) {
    const value = params[name];
    if (typeof value === "string") query.set(name, value);
  }
  const search = query.toString();
  return search === "" ? "/widget-auth" : `/widget-auth?${search}`;
}

export default async function WidgetAuthPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  if (user === null) redirect(loginPathFor(returnPath(params)));

  const decision = await decideWidgetAuth(user.id, params.projectId, params.origin);
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Sign in to review</h1>
      {decision.kind === "ok" ? (
        <WidgetAuthClient projectId={decision.projectId} targetOrigin={decision.targetOrigin} />
      ) : (
        <p role="alert" className="text-sm text-destructive">
          {ERRORS[decision.kind]}
        </p>
      )}
    </main>
  );
}
