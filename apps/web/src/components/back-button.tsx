// Outline button with a left arrow that links back to a parent page. A real link, not
// `router.back()`, so it also works when the page was opened from a shared URL.
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function BackButton({
  href,
  children,
  className,
}: {
  href: string;
  children: string;
  className?: string;
}) {
  return (
    <Button asChild variant="outline" size="sm" className={cn("self-start", className)}>
      <Link href={href}>
        <ArrowLeft aria-hidden="true" className="size-4" />
        {children}
      </Link>
    </Button>
  );
}
