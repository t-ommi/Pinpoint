"use client";

// Edit_Confirmation and Delete_Confirmation dialog (Req 9.3, 9.6, 13.2, 13.12, 13.13, 14.2).
// Built on the native <dialog> element opened with showModal(), which gives focus containment,
// Escape handling and an inert background in Chromium. The caller owns the `open` state:
// Escape fires the dialog's `cancel` event, which is prevented and mapped to `onCancel`, so the
// dialog only closes when the caller sets `open` to false. On close, keyboard focus returns to
// `returnFocusRef` (for example the save button or the delete control) when it is still in the
// document.
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { Text } from "@/components/text";
import { Button } from "@/components/ui/button";

export type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** "destructive" for Delete_Confirmation. */
  confirmVariant?: "default" | "destructive";
  /** While true the confirm and cancel buttons are disabled and Escape is ignored (Req 13.13). */
  pending?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  returnFocusRef?: RefObject<HTMLElement | null>;
};

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  confirmVariant = "default",
  pending = false,
  onConfirm,
  onCancel,
  returnFocusRef,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  // Blocks a second onConfirm before the caller has re-rendered with `pending` (double click).
  const confirmedRef = useRef(false);
  const pendingRef = useRef(pending);
  const onCancelRef = useRef(onCancel);
  pendingRef.current = pending;
  onCancelRef.current = onCancel;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      const target = returnFocusRef?.current;
      if (target?.isConnected) target.focus();
    }
  }, [open, returnFocusRef]);

  // A new opening, or the end of a request, allows one more confirmation.
  useEffect(() => {
    if (!pending) confirmedRef.current = false;
  }, [open, pending]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!pendingRef.current) onCancelRef.current();
    };
    dialog.addEventListener("cancel", handleCancel);
    return () => dialog.removeEventListener("cancel", handleCancel);
  }, []);

  // Close without returning focus if the dialog unmounts while open.
  useEffect(() => {
    const dialog = dialogRef.current;
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  const handleConfirm = () => {
    if (pending || confirmedRef.current) return;
    confirmedRef.current = true;
    onConfirm();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className="m-auto w-full max-w-md rounded-lg border bg-background p-6 text-foreground shadow-lg backdrop:bg-black/50"
    >
      <Text as="h2" id={titleId} className="text-lg font-semibold" value={title} />
      <div id={descriptionId} className="mt-2 text-sm text-muted-foreground">
        {description}
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={() => onCancel()}>
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant={confirmVariant}
          disabled={pending}
          aria-busy={pending || undefined}
          onClick={handleConfirm}
        >
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}
