// initAnnotation: the single entry point of the Annotation_Package (Req 32.5 to 32.8).
import { isUnlocated, resolveAnchor } from "./anchor-resolver";
import { createClickInterceptor, type SelectHandler } from "./click-interceptor";
import { createFeedbackStore, type FeedbackStore } from "./feedback-store";
import type { ApiClient, AuthProvider, PanelHost, Storage } from "./hosts";
import { createReviewModeController, type ReviewModeHooks } from "./review-mode";
import { createUiRoot, isInsideUiRoot, type UiRoot } from "./ui-root";

export interface AnnotationOptions {
  projectId: string;
  auth: AuthProvider;
  api: ApiClient;
  storage: Storage;
  panel: PanelHost;
  /** Defaults to the global `document`; injectable for tests. */
  document?: Document;
}

export interface AnnotationHandle {
  /** Turns Review_Mode on. No-op while on or after destroy. */
  enable(): void;
  /** Turns Review_Mode off. No-op while off or after destroy. */
  disable(): void;
  /** Turns Review_Mode off and removes every Pinpoint element and listener. Later calls are no-ops. */
  destroy(): void;
  /** Called by the integration on SPA navigation. Invalid URLs and calls after destroy are ignored. */
  setPageUrl(rawUrl: string): void;
}

export type AnnotationArgument = "projectId" | "auth" | "api" | "storage" | "panel" | "document";

export class AnnotationInitError extends Error {
  readonly missing: readonly AnnotationArgument[];
  constructor(missing: readonly AnnotationArgument[]) {
    super(`initAnnotation: missing required argument(s): ${missing.join(", ")}`);
    this.name = "AnnotationInitError";
    this.missing = missing;
  }
}

const HOST_INTERFACE_KEYS = ["auth", "api", "storage", "panel"] as const;

function isObjectLike(value: unknown): boolean {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function resolveDocument(opts: Partial<AnnotationOptions>): Document | null {
  if (opts.document !== undefined) return isObjectLike(opts.document) ? opts.document : null;
  return typeof document === "undefined" ? null : document;
}

export function initAnnotation(options: AnnotationOptions): AnnotationHandle {
  // Validate everything before touching the DOM (Req 32.6).
  const opts: Partial<AnnotationOptions> = isObjectLike(options) ? options : {};
  const missing: AnnotationArgument[] = [];
  if (typeof opts.projectId !== "string" || opts.projectId.trim() === "") missing.push("projectId");
  for (const key of HOST_INTERFACE_KEYS) if (!isObjectLike(opts[key])) missing.push(key);
  const doc = resolveDocument(opts);
  if (doc === null || !doc.documentElement) missing.push("document");
  if (missing.length > 0 || doc === null) throw new AnnotationInitError(missing);

  // createUiRoot appends the host as its last step, so a failure leaves nothing in the page.
  const ui: UiRoot = createUiRoot(doc);
  let destroyed = false;
  // Selection target for the ClickInterceptor. The Composer (task 7.9) replaces this no-op.
  const onSelect: SelectHandler = () => undefined;
  const interceptor = createClickInterceptor({ ui, onSelect });
  // Hook points: the Composer (task 7.9) sets isComposerOpen/closeComposer on this object.
  const reviewHooks: ReviewModeHooks = {
    onPointerEvent: interceptor.onPointerEvent,
    onKeydown: interceptor.onKeydown,
  };
  const reviewMode = createReviewModeController({ ui, hooks: reviewHooks });
  const isExcluded = (node: Element) => isInsideUiRoot(ui, node);
  const store: FeedbackStore<Element> = createFeedbackStore({
    // Validated above.
    api: opts.api as ApiClient,
    resolve: (anchor) => {
      const found = resolveAnchor(anchor, doc, isExcluded);
      return isUnlocated(found) ? null : found;
    },
  });

  const handle: AnnotationHandle = {
    enable() {
      if (destroyed) return;
      reviewMode.enable();
    },
    disable() {
      if (destroyed) return;
      reviewMode.disable();
    },
    destroy() {
      if (destroyed) return;
      reviewMode.destroy();
      store.destroy();
      destroyed = true;
      ui.remove();
    },
    setPageUrl(rawUrl: string) {
      if (destroyed) return;
      store.setPageUrl(rawUrl);
    },
  };
  return handle;
}
