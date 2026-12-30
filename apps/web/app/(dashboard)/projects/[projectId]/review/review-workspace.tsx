"use client";
// Review_Workspace (design "Dashboard and Review_Workspace pages"; Req 24.5, 25, 27.1, 27.2, 27.7).
//
// The iframe shows the reviewed site; the Widget inside it talks to this page through the Bridge
// controller, which fetches a Review_Token before it answers the handshake. Pin numbers and the
// located state come from the Widget's `feedback.state` messages; the Feedback itself is read
// from `GET /api/projects/:projectId/feedback?pageUrl=…` for the iframe's current Page.
//
// If no valid handshake arrives within 10 seconds of setting the iframe `src`, a fallback
// message offers to open the site in a new tab, where the Widget uses its In_Page_Panel. A
// handshake that arrives later removes the message again (Req 27.7).
//
// Markup (annotation-tools Req 9.3, 16.10, 17.1, 19.7): a Widget that announced `capabilities`
// reports `feedback.markupState`, shown as "May have moved" and per-item "Unlocated" with a
// Reattach button, and may be asked to start a Markup_Edit. `feedback.markupEdited` refetches the
// list, and the open thread remounts with the new Markup.
import {
  PRIORITIES,
  PrioritySchema,
  can,
  type FeedbackDTO,
  type ListResponse,
  type Priority,
  type ReplyDTO,
  type Role,
} from "@pinpoint/shared";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BackButton } from "@/components/back-button";
import { EditedMarker } from "@/components/feedback/edited-marker";
import { ThreadView } from "@/components/feedback/thread-view";
import { Text } from "@/components/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CategoryBadge,
  EmptyState,
  ErrorState,
  FilteredEmptyState,
  LoadingState,
  PriorityBadge,
  REQUEST_ERROR_MESSAGES,
  REQUEST_TIMEOUT_MS,
  StatusBadge,
  fetchJson,
  toRequestError,
  useRequest,
} from "@/components/ui-state";
import {
  createBridgeController,
  createReviewTokenFetcher,
  type BridgeController,
  type BridgeControllerHandlers,
} from "@/lib/bridge-controller";
import {
  EMBED_FALLBACK_MS,
  RECREATE_PARAM,
  VIEWPORT_PRESETS,
  buildRecreateOn,
  buildSidebarEntries,
  canonicalOrSelf,
  countOpen,
  fallbackUrl,
  fitScale,
  initialRecreateState,
  mismatchLabel,
  readCurrentEnvironment,
  recreateFallbackText,
  recreateReducer,
  scalePercent,
  type RecreateOn,
  type SidebarEntry,
  type ViewportPresetId,
  type WidgetFeedbackState,
  type WidgetMarkupState,
} from "@/lib/review-workspace";
import { cn } from "@/lib/utils";

export type ReviewWorkspaceProps = {
  projectId: string;
  projectName: string;
  baseUrl: string;
  allowedOrigins: readonly string[];
  role: Role;
  /** The signed-in User's ID, for author-only controls in the sidebar thread. */
  userId?: string;
  /** First iframe `src`: the Base_URL or the Page of the thread the link came from (Req 24.5). */
  initialUrl: string;
  /** Feedback to select first, from the `thread` query parameter (Req 24.5). */
  initialThreadId: string | null;
  /** Raw `recreate` query value; a valid Feedback ID starts Recreate_Mode (Req 4.3, 4.14). */
  initialRecreate?: string | null;
};

type PageList = { url: string; items: FeedbackDTO[] };
type PageListError = { url: string; message: string };

const errorMessage = (error: unknown): string =>
  error instanceof DOMException && error.name === "TimeoutError"
    ? REQUEST_ERROR_MESSAGES.timeout
    : toRequestError(error).message;

export function ReviewWorkspace({
  projectId,
  projectName,
  baseUrl,
  allowedOrigins,
  role,
  userId,
  initialUrl,
  initialThreadId,
  initialRecreate = null,
}: ReviewWorkspaceProps) {
  const router = useRouter();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const controllerRef = useRef<BridgeController | null>(null);
  // Bumped to remount the iframe, which assigns its `src` again.
  const [frameKey, setFrameKey] = useState(0);
  const [recreate, dispatchRecreate] = useReducer(
    recreateReducer,
    initialRecreate,
    initialRecreateState,
  );
  // The iframe `src`. Null until the Feedback of a `recreate` link is known, so the iframe loads
  // that Feedback's Page and not the Base_URL first (Req 4.4, 4.14).
  const [frameUrl, setFrameUrl] = useState<string | null>(() =>
    initialRecreateState(initialRecreate).kind === "loading" ? null : initialUrl,
  );
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const areaRef = useRef<HTMLDivElement>(null);
  // Recreate_Mode data to apply once the Bridge handshake completes (Req 4.6, 4.8).
  const pendingRecreate = useRef<RecreateOn | null>(null);
  const [currentUrl, setCurrentUrl] = useState(() => canonicalOrSelf(initialUrl));
  const [connected, setConnected] = useState(false);
  const [fallbackVisible, setFallbackVisible] = useState(false);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [reviewMode, setReviewMode] = useState(false);
  // The Feedback the Widget is reattaching, from `reviewMode.changed` (Req 28.3).
  const [reattachingId, setReattachingId] = useState<string | null>(null);
  const [widgetState, setWidgetState] = useState<WidgetFeedbackState | null>(null);
  // The Widget announced `capabilities`, so the Markup messages may be sent (annotation-tools Req 9.3).
  const [markupSupported, setMarkupSupported] = useState(false);
  // The Widget's `feedback.markupState` for the current Page (Req 16.10, 19.7).
  const [markupState, setMarkupState] = useState<WidgetMarkupState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialThreadId);
  const [preset, setPreset] = useState<ViewportPresetId>("full");
  // Sidebar Priority filter (Req 7.4). It narrows the loaded list; it is not kept in the URL.
  const [priorityFilter, setPriorityFilter] = useState<Priority | undefined>(undefined);
  const [list, setList] = useState<PageList | null>(null);
  const [listError, setListError] = useState<PageListError | null>(null);
  const listSeq = useRef(0);
  const handshakeSeen = useRef(false);
  // The thread from the link is sent to the Widget once it reports its Feedback state.
  const pendingSelect = useRef<string | null>(initialThreadId);
  const entryRefs = useRef(new Map<string, HTMLLIElement>());
  const reattachButtons = useRef(new Map<string, HTMLButtonElement>());
  // The Feedback whose Reattach button gets focus once reattach mode has ended.
  const returnFocusTo = useRef<string | null>(null);

  const loadList = useCallback(
    async (url: string) => {
      const seq = ++listSeq.current;
      const query = new URLSearchParams({ pageUrl: url }).toString();
      try {
        const data = (await fetchJson(
          `/api/projects/${encodeURIComponent(projectId)}/feedback?${query}`,
          { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), cache: "no-store" },
        )) as ListResponse<FeedbackDTO>;
        if (seq !== listSeq.current) return;
        setList({ url, items: data.items });
        setListError(null);
      } catch (error) {
        if (seq === listSeq.current) setListError({ url, message: errorMessage(error) });
      }
    },
    [projectId],
  );

  useEffect(() => {
    void loadList(currentUrl);
  }, [currentUrl, loadList]);

  /** The iframe reports a Page; a new Canonical_URL replaces the sidebar (Req 25.8). */
  const changePage = (url: string) => {
    const canonical = canonicalOrSelf(url);
    if (canonical === currentUrl) return;
    setCurrentUrl(canonical);
    setSelectedId(null);
    setWidgetState(null);
    setMarkupState(null);
    setReattachingId(null);
    pendingSelect.current = null;
  };

  // Bridge events go through this ref, so the controller always calls the latest closures.
  const handlers = useRef<BridgeControllerHandlers>({});
  useEffect(() => {
    handlers.current = {
      onHandshakeRequest: ({ pageUrl }) => {
        handshakeSeen.current = true;
        // A late handshake removes the fallback (Req 27.7).
        setFallbackVisible(false);
        setBridgeError(null);
        setConnected(false);
        // A new document announces its capabilities and Markup state again.
        setMarkupSupported(false);
        setMarkupState(null);
        // A new document starts with Review_Mode off.
        setReviewMode(false);
        setReattachingId(null);
        changePage(pageUrl);
      },
      onConnected: () => {
        setConnected(true);
        const pending = pendingRecreate.current;
        if (pending !== null) {
          pendingRecreate.current = null;
          applyRecreate(pending, false);
        }
      },
      onTokenError: () =>
        setBridgeError("The review session could not be started. Reload the site to try again."),
      onPageChanged: changePage,
      onFeedbackState: (items) => {
        setWidgetState(items);
        const pending = pendingSelect.current;
        if (pending !== null) {
          pendingSelect.current = null;
          controllerRef.current?.selectThread(pending);
        }
      },
      onPinActivated: (feedbackId) => setSelectedId(feedbackId),
      onReviewModeChanged: ({ on, reattachFeedbackId }) => {
        setReviewMode(on);
        setReattachingId(on ? (reattachFeedbackId ?? null) : null);
      },
      onFeedbackCreated: () => void loadList(currentUrl),
      onFeedbackReattached: () => void loadList(currentUrl),
      onCapabilities: () => setMarkupSupported(true),
      onMarkupState: (items) => setMarkupState(items),
      // The open thread remounts once the list holds the new Markup (Req 17.11).
      onMarkupEdited: () => void loadList(currentUrl),
    };
  });

  useEffect(() => {
    const h = () => handlers.current;
    const controller = createBridgeController({
      window,
      getFrameWindow: () => frameRef.current?.contentWindow ?? null,
      baseUrl,
      allowedOrigins,
      fetchToken: createReviewTokenFetcher(projectId),
      warn: process.env.NODE_ENV === "development" ? (m) => console.warn(m) : undefined,
      onHandshakeRequest: (info) => h().onHandshakeRequest?.(info),
      onConnected: (info) => h().onConnected?.(info),
      onTokenError: (error) => h().onTokenError?.(error),
      onPageChanged: (url) => h().onPageChanged?.(url),
      onFeedbackState: (items) => h().onFeedbackState?.(items),
      onPinActivated: (id) => h().onPinActivated?.(id),
      onReviewModeChanged: (payload) => h().onReviewModeChanged?.(payload),
      onFeedbackCreated: (id) => h().onFeedbackCreated?.(id),
      onFeedbackReattached: (id) => h().onFeedbackReattached?.(id),
      onCapabilities: (payload) => h().onCapabilities?.(payload),
      onMarkupState: (items) => h().onMarkupState?.(items),
      onMarkupEdited: (id) => h().onMarkupEdited?.(id),
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [projectId, baseUrl, allowedOrigins]);

  // Each `src` assignment forgets the old handshake and starts the 10-second fallback timer
  // (Req 27.1). The `src` is assigned here, after the Bridge controller above is listening, and
  // not in the server-rendered markup: an iframe loading during hydration would send its one
  // `handshake.request` before any listener exists, and the handshake would never complete.
  useEffect(() => {
    controllerRef.current?.reset();
    handshakeSeen.current = false;
    if (frameUrl === null) return;
    // A remounted iframe (`frameKey`) has no `src` yet; the check skips a second assignment when
    // development Strict Mode runs this effect twice.
    const frame = frameRef.current;
    if (frame !== null && frame.getAttribute("src") !== frameUrl) frame.src = frameUrl;
    const timer = setTimeout(() => {
      if (!handshakeSeen.current) setFallbackVisible(true);
    }, EMBED_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [frameKey, frameUrl]);

  const reloadFrame = () => {
    setConnected(false);
    setMarkupSupported(false);
    setMarkupState(null);
    setReviewMode(false);
    setReattachingId(null);
    setBridgeError(null);
    setFallbackVisible(false);
    setFrameKey((key) => key + 1);
  };

  // A selection from a Pin scrolls its thread into view (Req 25.3).
  useEffect(() => {
    if (selectedId === null) return;
    entryRefs.current.get(selectedId)?.scrollIntoView?.({ block: "nearest" });
    frameRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  useEffect(() => {
    const id = returnFocusTo.current;
    if (reattachingId !== null || id === null) return;
    returnFocusTo.current = null;
    reattachButtons.current.get(id)?.focus();
  }, [reattachingId]);

  /** Sets or removes the `recreate` query parameter without reloading the page (Req 4.12, 4.13). */
  const syncRecreateParam = (feedbackId: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (feedbackId === null) params.delete(RECREATE_PARAM);
    else params.set(RECREATE_PARAM, feedbackId);
    const query = params.toString();
    router.replace(`${window.location.pathname}${query === "" ? "" : `?${query}`}`, {
      scroll: false,
    });
  };

  /** Scrolls the Widget to the captured position, or selects the thread (Req 4.6, 4.8). */
  const applyRecreate = (on: RecreateOn, immediate: boolean) => {
    const id = on.feedback.id;
    setSelectedId(id);
    if (on.scroll !== null) {
      controllerRef.current?.scrollTo(id, on.scroll.x, on.scroll.y);
    } else if (immediate) {
      controllerRef.current?.selectThread(id);
    } else {
      // The Widget reports its Feedback state right after the handshake.
      pendingSelect.current = id;
    }
  };

  /** Enters Recreate_Mode for a loaded Feedback (Req 4.3, 4.4, 4.13). */
  const enterRecreate = (feedback: FeedbackDTO, syncUrl = false) => {
    const on = buildRecreateOn(feedback, readCurrentEnvironment(window));
    dispatchRecreate({ type: "start", feedbackId: feedback.id });
    dispatchRecreate({ type: "loaded", feedbackId: feedback.id, on });
    setSelectedId(feedback.id);
    if (syncUrl) syncRecreateParam(feedback.id);
    const target = canonicalOrSelf(feedback.canonicalUrl);
    if (connected && target === currentUrl) {
      applyRecreate(on, true);
      return;
    }
    pendingRecreate.current = on;
    setConnected(false);
    setReviewMode(false);
    setReattachingId(null);
    setBridgeError(null);
    setFallbackVisible(false);
    setFrameUrl(feedback.canonicalUrl);
    setFrameKey((key) => key + 1);
  };

  // A `recreate` link: load the Feedback, then enter Recreate_Mode or show not found (Req 4.14).
  const loadingId = recreate.kind === "loading" ? recreate.feedbackId : null;
  useEffect(() => {
    if (loadingId === null) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const feedback = (await fetchJson(
          `/api/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(loadingId)}`,
          { signal: controller.signal, cache: "no-store" },
        )) as FeedbackDTO;
        if (feedback.id !== loadingId || feedback.projectId !== projectId) throw new Error("x");
        enterRecreate(feedback);
      } catch {
        if (controller.signal.aborted) return;
        dispatchRecreate({ type: "notFound" });
        loadBase();
      }
    })();
    return () => controller.abort();
    // `enterRecreate` and `loadBase` read current state; the request depends on the ID only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingId, projectId]);

  /** Loads the Project Base_URL in the iframe when it has no `src` yet (Req 4.14). */
  const loadBase = () => {
    setFrameUrl((url) => url ?? baseUrl);
  };

  /** Leaves Recreate_Mode and applies a preset or full width (Req 4.12). */
  const leaveRecreate = (nextPreset: ViewportPresetId) => {
    pendingRecreate.current = null;
    dispatchRecreate({ type: "exit" });
    setPreset(nextPreset);
    syncRecreateParam(null);
  };

  const selectPreset = (id: ViewportPresetId) => {
    if (recreate.kind !== "off") leaveRecreate(id);
    else setPreset(id);
  };

  // Size of the area the iframe has to fit into, for the Recreate_Mode scale (Req 4.5).
  useEffect(() => {
    if (recreate.kind !== "on") return;
    const measure = () => {
      const width = areaRef.current?.clientWidth ?? 0;
      setAvailable({ width, height: Math.round(window.innerHeight * 0.7) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [recreate.kind]);

  const toggleReviewMode = () => {
    const next = !reviewMode;
    setReviewMode(next);
    if (!next) setReattachingId(null);
    controllerRef.current?.setReviewMode(next);
  };

  /** Asks the Widget to enter reattach mode; it confirms with `reviewMode.changed` (Req 28.3). */
  const startReattach = (feedbackId: string) => {
    controllerRef.current?.startReattach(feedbackId);
  };

  /** Leaves reattach mode without a request, like Escape in the site (Req 28.6). */
  const cancelReattach = () => {
    // The Cancel control disappears, so focus goes back to the Reattach button (Req 29.9).
    returnFocusTo.current = reattachingId;
    setReviewMode(false);
    setReattachingId(null);
    controllerRef.current?.setReviewMode(false);
  };

  /** Asks the Widget to reattach one Group_Item (annotation-tools Req 16.12). */
  const startItemReattach = (feedbackId: string, itemIndex: number) => {
    controllerRef.current?.startItemReattach(feedbackId, itemIndex);
  };

  /** Asks the Widget to open a Markup_Edit draft (annotation-tools Req 17.1, 17.2). */
  const startMarkupEdit = (feedbackId: string) => {
    controllerRef.current?.startMarkupEdit(feedbackId);
  };

  const selectThread = (feedbackId: string) => {
    if (feedbackId === selectedId) {
      setSelectedId(null);
      return;
    }
    setSelectedId(feedbackId);
    pendingSelect.current = null;
    controllerRef.current?.selectThread(feedbackId);
  };

  const onThreadChanged = () => {
    void loadList(currentUrl);
    controllerRef.current?.refreshFeedback();
  };

  const loaded = list !== null && list.url === currentUrl ? list : null;
  const failed = listError !== null && listError.url === currentUrl ? listError : null;
  const allEntries =
    loaded === null ? [] : buildSidebarEntries(loaded.items, widgetState, markupState);
  const entries =
    priorityFilter === undefined
      ? allEntries
      : allEntries.filter((e) => e.feedback.priority === priorityFilter);
  const reattaching =
    reattachingId === null ? null : (entries.find((e) => e.feedback.id === reattachingId) ?? null);
  // Reattach needs the Widget on this Page; Reviewers and up may reattach (Req 28.3, 28.5).
  const canReattach = connected && can(role, "feedback.reattach");
  // Markup messages need a Widget that announced `capabilities` (annotation-tools Req 9.3).
  const markupReady = connected && markupSupported;
  const width = VIEWPORT_PRESETS.find((p) => p.id === preset)?.width ?? null;
  const recreateOn = recreate.kind === "on" ? recreate : null;
  const scale = recreateOn === null ? 1 : fitScale(recreateOn.viewport, available);
  const openUrl =
    recreateOn === null
      ? fallbackUrl(currentUrl, baseUrl)
      : fallbackUrl(recreateOn.feedback.canonicalUrl, baseUrl);

  return (
    // data-layout="wide" lets the Dashboard <main> use the full width for the iframe.
    <div data-layout="wide" className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <BackButton href={`/projects/${projectId}`} className="mb-2">
            Back to project
          </BackButton>
          <Text as="h1" value={projectName} className="truncate text-xl font-semibold" />
          <p className="break-all text-sm text-muted-foreground" data-testid="current-url">
            {currentUrl}
          </p>
        </div>
        <p className="text-sm" aria-live="polite">
          {loaded === null ? "Open count loading" : `${countOpen(loaded.items)} open`}
        </p>
        <button
          type="button"
          role="switch"
          aria-checked={reviewMode}
          disabled={!connected}
          onClick={toggleReviewMode}
          className={cn(
            "inline-flex h-9 items-center gap-2 rounded-md border px-3 text-sm font-medium",
            "disabled:cursor-not-allowed disabled:opacity-50",
            reviewMode ? "border-primary bg-primary text-primary-foreground" : "border-input",
          )}
        >
          <span>Review mode</span>
          <span aria-hidden="true">{reviewMode ? "On" : "Off"}</span>
        </button>
        <div role="group" aria-label="Viewport" className="flex flex-wrap gap-1">
          {VIEWPORT_PRESETS.map((p) => (
            <Button
              key={p.id}
              type="button"
              size="sm"
              variant={preset === p.id ? "default" : "outline"}
              aria-pressed={preset === p.id}
              onClick={() => selectPreset(p.id)}
            >
              {p.width === null ? p.label : `${p.label} ${p.width}px`}
            </Button>
          ))}
        </div>
        {recreateOn === null ? null : (
          <div className="flex flex-wrap items-center gap-2" data-testid="recreate-toolbar">
            <p className="text-sm" data-testid="recreate-size">
              Recreating at {recreateOn.viewport.width} × {recreateOn.viewport.height}
            </p>
            <p className="text-sm" data-testid="recreate-scale">
              Scale {scalePercent(scale)}%
            </p>
            <Button type="button" size="sm" variant="outline" onClick={() => leaveRecreate("full")}>
              Exit recreate
            </Button>
          </div>
        )}
      </header>

      {recreate.kind === "notFound" ? (
        <p role="status" className="rounded-lg border border-dashed p-3 text-sm">
          The feedback to recreate was not found. Showing the project site instead.
        </p>
      ) : null}
      {recreate.kind === "loading" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading the feedback to recreate…
        </p>
      ) : null}
      {recreateOn === null || recreateOn.mismatches.length === 0 ? null : (
        <div
          role="note"
          data-testid="environment-mismatch"
          className="rounded-lg border border-dashed p-3 text-sm"
        >
          <p className="font-medium">
            This browser differs from the reviewer's. These values cannot be reproduced inside the
            iframe:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {recreateOn.mismatches.map((m) => (
              <li key={m.field}>
                {mismatchLabel(m.field)}: captured <Text value={m.captured} as="span" />, current{" "}
                <Text value={m.current} as="span" />
              </li>
            ))}
          </ul>
        </div>
      )}

      {fallbackVisible ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-4"
        >
          <p className="text-sm">
            This site cannot be embedded in the review workspace. Open it in a new tab to review it
            with the in-page panel.
          </p>
          {recreateOn === null ? null : (
            <p className="text-sm">
              {recreateFallbackText(recreateOn.viewport, recreateOn.scroll)}
            </p>
          )}
          <Button asChild variant="outline" size="sm">
            <a href={openUrl} target="_blank" rel="noopener noreferrer">
              Open in new tab
            </a>
          </Button>
        </div>
      ) : null}
      {bridgeError === null ? null : (
        <ErrorState message={bridgeError} onRetry={reloadFrame} retryLabel="Reload site" />
      )}

      <div className="flex min-w-0 flex-col gap-4 lg:flex-row">
        <div
          ref={areaRef}
          className="min-w-0 flex-1 overflow-x-auto rounded-lg border lg:sticky lg:top-4 lg:self-start"
        >
          <div
            className="mx-auto"
            data-testid="frame-box"
            style={
              recreateOn === null
                ? undefined
                : {
                    width: recreateOn.viewport.width * scale,
                    height: recreateOn.viewport.height * scale,
                  }
            }
          >
            <iframe
              key={frameKey}
              ref={frameRef}
              title={`Reviewed site for ${projectName}`}
              className={cn(
                "block max-w-none border-0 bg-white",
                recreateOn === null && "mx-auto h-[70vh]",
              )}
              style={
                recreateOn === null
                  ? { width: width === null ? "100%" : `${width}px` }
                  : {
                      width: recreateOn.viewport.width,
                      height: recreateOn.viewport.height,
                      transform: `scale(${scale})`,
                      transformOrigin: "top left",
                    }
              }
            />
          </div>
        </div>

        <aside aria-labelledby="sidebar-heading" className="flex w-full flex-col gap-3 lg:w-80">
          <h2 id="sidebar-heading" className="text-lg font-semibold">
            Feedback on this page
          </h2>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="sidebar-priority-filter" className="text-sm font-medium">
              Priority
            </label>
            <select
              id="sidebar-priority-filter"
              value={priorityFilter ?? ""}
              onChange={(event) => {
                const parsed = PrioritySchema.safeParse(event.target.value);
                setPriorityFilter(parsed.success ? parsed.data : undefined);
              }}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm focus-visible:border-ring"
            >
              <option value="">All</option>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          {reattaching === null ? null : (
            <div
              role="status"
              data-testid="reattach-indicator"
              className="flex flex-col items-start gap-2 rounded-lg border border-primary p-3"
            >
              <p className="break-words text-sm">
                Reattaching “{reattaching.feedback.title}”. Select the element for this Feedback in
                the site, or press Escape in the site to cancel.
              </p>
              <Button type="button" size="sm" variant="outline" onClick={cancelReattach}>
                Cancel reattach
              </Button>
            </div>
          )}
          {failed !== null ? (
            <ErrorState
              message={`The Feedback could not be loaded. ${failed.message}`}
              onRetry={() => void loadList(currentUrl)}
            />
          ) : loaded === null ? (
            <LoadingState label="Feedback" />
          ) : entries.length === 0 && priorityFilter !== undefined ? (
            <FilteredEmptyState onClearFilters={() => setPriorityFilter(undefined)} />
          ) : entries.length === 0 ? (
            <EmptyState
              itemType="Feedback"
              role={role}
              description="Turn on review mode and select an element on the page to leave Feedback."
              actions={
                connected && !reviewMode
                  ? [
                      {
                        label: "Turn on review mode",
                        op: "feedback.create",
                        onClick: toggleReviewMode,
                      },
                    ]
                  : []
              }
            />
          ) : (
            // Bounded, focusable scroll region so a long list does not lengthen the page
            // (axe scrollable-region-focusable, Req 29.4).
            <div
              role="region"
              aria-label="Feedback list"
              tabIndex={0}
              className="max-h-[60vh] overflow-y-auto lg:max-h-[calc(100vh-10rem)]"
            >
              <ol className="flex flex-col gap-2">
                {entries.map((entry) => (
                  <SidebarItem
                    key={entry.feedback.id}
                    entry={entry}
                    selected={entry.feedback.id === selectedId}
                    onSelect={() => selectThread(entry.feedback.id)}
                    onReattach={
                      canReattach && entry.located === false
                        ? () => startReattach(entry.feedback.id)
                        : undefined
                    }
                    onRecreate={() => enterRecreate(entry.feedback, true)}
                    reattaching={entry.feedback.id === reattachingId}
                    reattachRef={(node) => {
                      if (node === null) reattachButtons.current.delete(entry.feedback.id);
                      else reattachButtons.current.set(entry.feedback.id, node);
                    }}
                    itemRef={(node) => {
                      if (node === null) entryRefs.current.delete(entry.feedback.id);
                      else entryRefs.current.set(entry.feedback.id, node);
                    }}
                  >
                    {entry.feedback.id === selectedId ? (
                      <SidebarThread
                        // A Markup change remounts the thread with the refetched Feedback (Req 17.11).
                        key={`${entry.feedback.id}:${entry.feedback.markupVersion ?? ""}:${entry.feedback.markupEditedAt ?? ""}`}
                        projectId={projectId}
                        role={role}
                        userId={userId}
                        feedback={entry.feedback}
                        unlocated={entry.located === false}
                        moved={entry.moved}
                        pinNumber={entry.pinNumber}
                        unlocatedItems={entry.unlocatedItems}
                        // Per-item reattach sends `group`, so it needs `canEditMarkup` (Req 16.12, 17.9).
                        onItemReattach={
                          canReattach && markupReady && entry.feedback.canEditMarkup === true
                            ? (itemIndex) => startItemReattach(entry.feedback.id, itemIndex)
                            : undefined
                        }
                        itemReattachDisabled={reattachingId !== null}
                        // Located Feedback only, while Review_Mode is on (Req 17.1, 17.12).
                        onEditMarkup={
                          markupReady &&
                          reviewMode &&
                          reattachingId === null &&
                          entry.located === true &&
                          entry.feedback.canEditMarkup === true
                            ? () => startMarkupEdit(entry.feedback.id)
                            : undefined
                        }
                        onChange={onThreadChanged}
                      />
                    ) : null}
                  </SidebarItem>
                ))}
              </ol>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function SidebarItem({
  entry,
  selected,
  onSelect,
  onReattach,
  onRecreate,
  reattaching = false,
  reattachRef,
  itemRef,
  children,
}: {
  entry: SidebarEntry;
  selected: boolean;
  onSelect: () => void;
  /** Present when the User may reattach this Unlocated_Feedback (Req 28.3). */
  onReattach?: () => void;
  /** Enters Recreate_Mode for this Feedback (Req 4.1, 4.13). */
  onRecreate: () => void;
  /** True while the Widget is in reattach mode for this Feedback. */
  reattaching?: boolean;
  reattachRef: (node: HTMLButtonElement | null) => void;
  itemRef: (node: HTMLLIElement | null) => void;
  children: ReactNode;
}) {
  const { feedback, pinNumber, located, moved } = entry;
  return (
    <li
      ref={itemRef}
      data-feedback-id={feedback.id}
      data-selected={selected || undefined}
      className={cn("flex flex-col gap-3 rounded-lg border p-3", selected && "border-primary")}
    >
      <button
        type="button"
        aria-expanded={selected}
        onClick={onSelect}
        className="flex flex-col items-start gap-2 rounded-md text-left"
      >
        <span className="flex items-center gap-2">
          {/* role="img" makes aria-label valid on the span; a plain span may not be named. */}
          <span
            role="img"
            aria-label={`Pin ${pinNumber}`}
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
          >
            {pinNumber}
          </span>
          <Text value={feedback.title} className="min-w-0 font-medium wrap-anywhere" />
        </span>
        <span className="flex flex-wrap items-center gap-2">
          <CategoryBadge category={feedback.category} />
          <StatusBadge status={feedback.status} />
          <PriorityBadge priority={feedback.priority} />
          {located === false ? <Badge variant="outline">Unlocated</Badge> : null}
          {moved && located !== false ? <Badge variant="outline">May have moved</Badge> : null}
        </span>
      </button>
      <EditedMarker contentVersion={feedback.contentVersion} editedAt={feedback.editedAt} />
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        aria-label={`Recreate “${feedback.title}”`}
        onClick={onRecreate}
      >
        Recreate
      </Button>
      {onReattach === undefined ? null : (
        <Button
          ref={reattachRef}
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={reattaching}
          aria-label={`Reattach “${feedback.title}” to an element`}
          onClick={onReattach}
        >
          {reattaching ? "Reattaching…" : "Reattach"}
        </Button>
      )}
      {children}
    </li>
  );
}

/** The selected thread: loads its Replies, then shows the shared thread view (Req 25.9). */
function SidebarThread({
  projectId,
  role,
  userId,
  feedback,
  unlocated,
  moved = false,
  pinNumber,
  unlocatedItems = [],
  onItemReattach,
  itemReattachDisabled = false,
  onEditMarkup,
  onChange,
}: {
  projectId: string;
  role: Role;
  userId?: string;
  feedback: FeedbackDTO;
  unlocated: boolean;
  /** The Widget reported the Markup as possibly moved (annotation-tools Req 19.7). */
  moved?: boolean;
  pinNumber: number;
  /** Indexes (1 or higher) of unresolved Group_Items (annotation-tools Req 16.10). */
  unlocatedItems?: readonly number[];
  /** Present when the User may reattach one Group_Item (annotation-tools Req 16.12). */
  onItemReattach?: (itemIndex: number) => void;
  itemReattachDisabled?: boolean;
  /** Present when "Edit markup" is offered (annotation-tools Req 17.1). */
  onEditMarkup?: () => void;
  onChange: () => void;
}) {
  const repliesUrl = `/api/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(feedback.id)}/replies`;
  const { state, retry } = useRequest(
    (signal) => fetchJson(repliesUrl, { signal }) as Promise<ListResponse<ReplyDTO>>,
    { immediate: true },
  );
  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      {unlocated ? (
        <p className="text-sm text-muted-foreground">
          The element for this Feedback was not found on the current Page.
        </p>
      ) : null}
      {moved && !unlocated ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <Badge variant="outline">May have moved</Badge>
          The marked content may have moved since this Feedback was left.
        </p>
      ) : null}
      {unlocatedItems.length === 0 ? null : (
        <ul aria-label="Unlocated items" className="flex flex-col gap-2">
          {unlocatedItems.map((itemIndex) => {
            // Pins show the item number after the Feedback number, the Primary_Item is item 1.
            const label = `Item ${pinNumber}.${itemIndex + 1}`;
            return (
              <li key={itemIndex} className="flex flex-wrap items-center gap-2 text-sm">
                <span>{label}</span>
                <Badge variant="outline">Unlocated</Badge>
                {onItemReattach === undefined ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={itemReattachDisabled}
                    aria-label={`Reattach ${label} of “${feedback.title}”`}
                    onClick={() => onItemReattach(itemIndex)}
                  >
                    Reattach
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {onEditMarkup === undefined ? null : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          onClick={onEditMarkup}
        >
          Edit markup
        </Button>
      )}
      {state.status === "error" ? (
        <ErrorState
          message={`The thread could not be loaded. ${state.error.message}`}
          onRetry={() => void retry()}
        />
      ) : state.status === "success" ? (
        <ThreadView
          projectId={projectId}
          role={role}
          userId={userId}
          initialFeedback={feedback}
          initialReplies={state.data.items}
          variant="sidebar"
          onChange={onChange}
        />
      ) : (
        <LoadingState label="thread" />
      )}
    </div>
  );
}
