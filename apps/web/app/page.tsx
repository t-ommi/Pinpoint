import Link from "next/link";

import { Button } from "@/components/ui/button";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-start justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Pinpoint</h1>
      <p className="text-muted-foreground">Collaborative website feedback.</p>
      <Button asChild>
        <Link href="/projects">Go to projects</Link>
      </Button>
    </main>
  );
}
