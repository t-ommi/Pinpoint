// PanelHost stub for the in-page case. The In_Page_Panel (task 14.15) and the Bridge PanelHost
// (task 14.11) replace it; until then thread and list requests are accepted and ignored.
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
