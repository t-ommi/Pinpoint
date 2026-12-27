"use client";
// Widget_Snippet display (Req 5.9). The snippet is React text inside <pre><code>, never HTML.
import { useRef } from "react";

import { CopyButton } from "./copy-button";

export function WidgetSnippet({ snippet }: { snippet: string }) {
  const codeRef = useRef<HTMLElement>(null);
  return (
    <section aria-labelledby="snippet-heading" className="flex flex-col gap-3">
      <h2 id="snippet-heading" className="text-lg font-semibold">
        Widget snippet
      </h2>
      <p className="text-sm text-muted-foreground">
        Add this script to every page of the website you want reviewed.
      </p>
      {/* Wrapped instead of scrolled: a scrolling <pre> would need its own Tab stop to be
          reachable by keyboard (axe scrollable-region-focusable, Req 29.4). */}
      <pre className="whitespace-pre-wrap break-all rounded-md border bg-muted p-3 text-sm">
        <code ref={codeRef} data-testid="widget-snippet">
          {snippet}
        </code>
      </pre>
      <CopyButton
        text={snippet}
        targetRef={codeRef}
        label="Copy snippet"
        copiedMessage="Snippet copied."
      />
    </section>
  );
}
