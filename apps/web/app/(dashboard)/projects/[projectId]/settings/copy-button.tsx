"use client";
// Copy-to-clipboard control for the Widget_Snippet and the Invite_Link (Req 5.9, 22.2). Success
// shows "Copied" beside the button and announces it. When the Clipboard API is missing or fails,
// the target text is selected so the User can copy it with the keyboard.
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { Button } from "@/components/ui/button";
import { useAnnounce } from "@/components/ui-state";

const RESET_MS = 4000;

function selectTarget(target: HTMLElement | null): void {
  if (target === null) return;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    target.focus();
    target.select();
    return;
  }
  const selection = window.getSelection();
  if (selection === null) return;
  const range = document.createRange();
  range.selectNodeContents(target);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function CopyButton({
  text,
  targetRef,
  label,
  copiedMessage,
}: {
  text: string;
  /** Element holding `text`, selected when copying fails. */
  targetRef: RefObject<HTMLElement | null>;
  /** Accessible button text, e.g. "Copy snippet". */
  label: string;
  /** Shown and announced after a successful copy. */
  copiedMessage: string;
}) {
  const announce = useAnnounce();
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  async function onCopy() {
    if (timer.current !== null) clearTimeout(timer.current);
    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (copied) {
      setResult("copied");
      announce(copiedMessage);
      timer.current = setTimeout(() => setResult(null), RESET_MS);
    } else {
      selectTarget(targetRef.current);
      setResult("failed");
      announce("Could not copy automatically. The text is selected; press Ctrl+C or Cmd+C.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onCopy}>
        {label}
      </Button>
      {result === "copied" ? (
        <span className="text-sm text-muted-foreground">{copiedMessage}</span>
      ) : null}
      {result === "failed" ? (
        <span className="text-sm text-destructive">
          Could not copy automatically. The text is selected; press Ctrl+C or Cmd+C.
        </span>
      ) : null}
    </div>
  );
}
