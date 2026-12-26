// PanelHost stub for the in-page case, used when the Bridge handshake does not complete. The
// In_Page_Panel (task 14.15) replaces it; until then thread and list requests are ignored.
import type { PanelHost, Unsubscribe } from "@pinpoint/annotation";

export interface PanelStubOptions {
  /** Keeps the launcher in sync if the Annotation_Package reports Review_Mode changes. */
  onReviewMode?: (on: boolean) => void;
}

const noop: Unsubscribe = () => {};

export function createPanelHostStub(options: PanelStubOptions = {}): PanelHost {
  return {
    kind: "in-page",
    showFeedbackList() {},
    openThread() {},
    onThreadSelected: () => noop,
    onReattachRequested: () => noop,
    onReviewModeRequested: () => noop,
    notifyReviewMode(on) {
      options.onReviewMode?.(on);
    },
    notifyFeedbackChanged() {},
  };
}
