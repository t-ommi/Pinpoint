// PLACEHOLDER: the project list is built in task 14.4 (Req 24.1, 24.2). This page exists so the
// sign-in and registration redirects to `/projects` land on a protected Dashboard route.
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Projects · Pinpoint" };

export default function ProjectsPage() {
  return (
    <section className="flex flex-col gap-2">
      <h1 className="text-2xl font-semibold">Projects</h1>
      <p className="text-muted-foreground">The project list is not built yet.</p>
    </section>
  );
}
