import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { loginPathFor } from "@/lib/auth-paths";
import { getCurrentUser } from "@/server/auth";

import { AccountForm } from "./account-form";

export const metadata: Metadata = { title: "Account · Pinpoint" };

export default async function AccountPage() {
  // The layout has already checked the Session; pages render in parallel with layouts, so the
  // page reads the User itself rather than relying on that.
  const user = await getCurrentUser();
  if (user === null) redirect(loginPathFor("/account"));
  return (
    <section className="flex max-w-md flex-col gap-6">
      <h1 className="text-2xl font-semibold">Account</h1>
      <AccountForm initialName={user.name} email={user.email} />
    </section>
  );
}
