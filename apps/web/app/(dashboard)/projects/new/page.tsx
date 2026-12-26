// New project page (Req 5.1, 5.3, 5.10). Any signed-in User may create a Project; the
// Dashboard layout has checked the Session.
import type { Metadata } from "next";

import { NewProjectForm } from "./new-project-form";

export const metadata: Metadata = { title: "New project · Pinpoint" };

export default function NewProjectPage() {
  return (
    <section className="flex max-w-md flex-col gap-6">
      <h1 className="text-2xl font-semibold">New project</h1>
      <NewProjectForm />
    </section>
  );
}
