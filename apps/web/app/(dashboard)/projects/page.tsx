// Project list (design "Dashboard and Review_Workspace pages"; Req 5.8, 24.1, 24.2, 24.8).
// Rendered per request from the stored data; the archived filter is `?archived=true`.
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { Button } from "@/components/ui/button";
import { loginPathFor } from "@/lib/auth-paths";
import { getCurrentUser } from "@/server/auth";
import { loadProjectList, prismaDashboardRepo } from "@/server/services/dashboard";

import { ProjectList } from "./project-list";

export const metadata: Metadata = { title: "Projects · Pinpoint" };

export default async function ProjectsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const archived = (await searchParams).archived === "true";
  // The layout has already checked the Session; pages render in parallel with layouts, so the
  // page reads the User itself.
  const user = await getCurrentUser();
  if (user === null) redirect(loginPathFor(archived ? "/projects?archived=true" : "/projects"));
  const items = await loadProjectList(prismaDashboardRepo, user.id, archived);

  return (
    <section className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">Projects</h1>
        <Button asChild>
          <Link href="/projects/new">New project</Link>
        </Button>
      </div>
      <ProjectList items={items} archived={archived} />
    </section>
  );
}
