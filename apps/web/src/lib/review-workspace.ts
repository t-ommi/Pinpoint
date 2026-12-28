// Pure helpers for the Review_Workspace page (design "Dashboard and Review_Workspace pages";
// Req 24.5, 25.1, 25.2, 25.6, 27.1, 27.2). No React and no DOM, so tests import them directly.
import { STATUSES, isOriginAllowed, normalizePageUrl, originOf } from "@pinpoint/shared";
import type { BridgePayload, FeedbackDTO } from "@pinpoint/shared";

/** No valid handshake within this time after the iframe `src` is set shows the fallback (Req 27.1). */
export const EMBED_FALLBACK_MS = 10_000;

/** Viewport presets and their iframe widths in CSS pixels (Req 25.6). `null` fills the area. */
export const VIEWPORT_PRESETS = [
  { id: "full", label: "Full width", width: null },
  { id: "desktop", label: "Desktop", width: 1280 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "mobile", label: "Mobile", width: 375 },
] as const;
export type ViewportPresetId = (typeof VIEWPORT_PRESETS)[number]["id"];

/**
 * The first iframe `src` (Req 24.5, 25.1): the `page` query value when it is an http(s) URL on an
 * origin the Project allows, as its Canonical_URL; otherwise the Project Base_URL. A link can
 * therefore never point the iframe at a site outside the Project.
 */
export function initialFrameUrl(
  pageParam: string | null | undefined,
  baseUrl: string,
  allowedOrigins: readonly string[],
): string {
  if (typeof pageParam !== "string" || pageParam === "") return baseUrl;
  const normalized = normalizePageUrl(pageParam);
  if (!normalized.ok) return baseUrl;
  const origin = originOf(normalized.value);
  return isOriginAllowed(origin, baseUrl, allowedOrigins) ? normalized.value : baseUrl;
}

/** The Canonical_URL of `url`, or `url` itself when it cannot be normalized. */
export function canonicalOrSelf(url: string): string {
  const normalized = normalizePageUrl(url);
  return normalized.ok ? normalized.value : url;
}

export type WidgetFeedbackState = BridgePayload<"feedback.state">["items"];

export type WidgetMarkupState = BridgePayload<"feedback.markupState">["items"];

export type SidebarEntry = {
  feedback: FeedbackDTO;
  /** From the Widget when it reported one; otherwise by creation order (Req 18.2). */
  pinNumber: number;
  /** `false` when the Widget reported the Anchor as unlocated; `null` before any report. */
  located: boolean | null;
  /** The Widget reported the Markup as possibly moved (annotation-tools Req 19.5, 19.7). */
  moved: boolean;
  /**
   * Item indexes (1 or higher, the Primary_Item is 0) of Group_Items the Widget could not
   * resolve, while the Feedback itself is located (annotation-tools Req 16.10).
   */
  unlocatedItems: number[];
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Sidebar entries for one Page, ordered by Pin number (Req 25.2, 28.1). Pin numbers and located
 * state come from the Widget's `feedback.state` message when it names the Feedback; otherwise the
 * Pin number follows ascending `(createdAt, id)`, the order the Widget numbers Pins in.
 */
export function buildSidebarEntries(
  items: readonly FeedbackDTO[],
  widgetState: WidgetFeedbackState | null,
  markupState: WidgetMarkupState | null = null,
): SidebarEntry[] {
  const reported = new Map((widgetState ?? []).map((item) => [item.id, item]));
  const markup = new Map((markupState ?? []).map((item) => [item.id, item]));
  const ordered = [...items].sort((a, b) => {
    const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return byTime !== 0 ? byTime : compareCodeUnits(a.id, b.id);
  });
  return ordered
    .map((feedback, index) => {
      const state = reported.get(feedback.id);
      const located = state === undefined ? null : state.located;
      const marked = markup.get(feedback.id);
      // Unlocated_Feedback uses the whole-Feedback reattach flow, not per-item (Req 16.11).
      const unlocatedItems =
        located === false
          ? []
          : (marked?.groupItems ?? []).flatMap((item, i) => (item.located ? [] : [i + 1]));
      return {
        feedback,
        pinNumber: state?.pinNumber ?? index + 1,
        located,
        moved: marked?.moved ?? false,
        unlocatedItems,
      };
    })
    .sort((a, b) => a.pinNumber - b.pinNumber);
}

const OPEN_STATUS = STATUSES[0];

/** The toolbar open count: Feedback on the current Page whose Status is Open (Req 25.1). */
export function countOpen(items: readonly Pick<FeedbackDTO, "status">[]): number {
  return items.filter((item) => item.status === OPEN_STATUS).length;
}

/** The URL the fallback button opens: the last loaded URL, else the Base_URL (Req 27.2). */
export function fallbackUrl(lastLoadedUrl: string | null, baseUrl: string): string {
  return lastLoadedUrl === null || lastLoadedUrl === "" ? baseUrl : lastLoadedUrl;
}
