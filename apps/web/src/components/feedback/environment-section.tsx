"use client";
// Environment section of a Thread_Surface (Req 3.1 to 3.5). It shows the Environment_Snapshot
// as a list of label/value rows and a control that copies the same details as plain text. A
// missing or invalid snapshot shows "Environment not captured" and the Captured_Viewport from
// the Anchor. Every value goes through <Text>, so markup in a value is shown as characters.
import {
  ENVIRONMENT_NOT_CAPTURED,
  environmentRows,
  environmentText,
  parseEnvironmentValue,
  UNKNOWN_VALUE,
} from "@pinpoint/shared";
import type { Anchor, Viewport } from "@pinpoint/shared";
import { useId, useMemo, useRef } from "react";

import { CopyButton } from "../../../app/(dashboard)/projects/[projectId]/settings/copy-button";
import { Text } from "@/components/text";

export const COPY_ENVIRONMENT_LABEL = "Copy environment";
export const ENVIRONMENT_COPIED_MESSAGE = "Environment details copied";

function anchorViewport(anchor: Anchor | null): Viewport | null {
  return anchor === null ? null : { width: anchor.viewportWidth, height: anchor.viewportHeight };
}

function viewportLabel(viewport: Viewport | null): string {
  return viewport === null ? UNKNOWN_VALUE : `${viewport.width} × ${viewport.height}`;
}

export function EnvironmentSection({
  environment,
  canonicalUrl,
  anchor,
  headingLevel = "h2",
}: {
  /** The Feedback's stored `environment` value; parsed here, invalid values count as missing. */
  environment: unknown;
  /** The Page Canonical_URL, included in the copied text. */
  canonicalUrl: string;
  /** The Feedback Anchor, whose viewport is shown when no snapshot was captured. */
  anchor: Anchor | null;
  /** "h2" on the Dashboard thread page, "h4" in the Review_Workspace sidebar. */
  headingLevel?: "h2" | "h4";
}) {
  const headingId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const env = useMemo(() => parseEnvironmentValue(environment), [environment]);
  const viewport = anchorViewport(anchor);

  // Unlocated Feedback without a snapshot has no Captured_Viewport, so its viewport is Unknown.
  const copyText =
    env !== null || viewport !== null
      ? environmentText(env, canonicalUrl, viewport ?? { width: 0, height: 0 })
      : [ENVIRONMENT_NOT_CAPTURED, `Viewport: ${UNKNOWN_VALUE}`, `Page URL: ${canonicalUrl}`].join(
          "\n",
        );

  const rows =
    env === null ? [{ label: "Viewport", value: viewportLabel(viewport) }] : environmentRows(env);
  const Heading = headingLevel;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <Heading
        id={headingId}
        className={headingLevel === "h2" ? "text-lg font-semibold" : "text-base font-semibold"}
      >
        Environment
      </Heading>
      <div ref={listRef} className="flex flex-col gap-2">
        {env === null ? (
          <p className="text-sm text-muted-foreground">{ENVIRONMENT_NOT_CAPTURED}</p>
        ) : null}
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          {rows.map(({ label, value }) => (
            <div key={label} className="contents">
              <dt className="text-muted-foreground">{label}</dt>
              <Text as="dd" value={value} className="break-words" />
            </div>
          ))}
        </dl>
      </div>
      <CopyButton
        text={copyText}
        targetRef={listRef}
        label={COPY_ENVIRONMENT_LABEL}
        copiedMessage={ENVIRONMENT_COPIED_MESSAGE}
      />
    </section>
  );
}
