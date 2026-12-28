// Host_Interfaces (Req 32.1). The Annotation_Package reaches authentication, the API, storage
// and the panel only through these interfaces, supplied by the integration (the Widget today,
// a browser extension later).
//
// Members added by annotation-tools are optional, so existing integrations compile and run
// unchanged (annotation-tools Req 11.2).
import type {
  Anchor,
  AreaV1,
  CreateFeedbackInput,
  FeedbackDTO,
  GroupV1,
  ReplyDTO,
  Role,
  Status,
} from "@pinpoint/shared";

/** Removes a previously registered callback. Calling it more than once is harmless. */
export type Unsubscribe = () => void;

export type SignInResult = "ok" | "popup_blocked" | "cancelled" | "origin_not_allowed";

export type ApiErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "validation"
  | "conflict"
  | "rate_limited"
  | "server"
  | "network"
  | "timeout";

export type ApiResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      kind: ApiErrorKind;
      message: string;
      fields?: string[];
      /** The API error `code` when known, such as `payload_too_large` (annotation-tools 16.7). */
      code?: string;
      /** Set on a `markup_conflict` 409: the current Feedback (annotation-tools Req 20.9). */
      current?: FeedbackDTO;
    };

/**
 * Body of a Markup `PATCH` (annotation-tools Req 10.2, 17.6, 20.5). `area: null` clears the
 * Primary_Item's Area; an absent `group` leaves the stored Group unchanged, `null` removes it.
 */
export type MarkupPatch = {
  anchor: Anchor;
  area: AreaV1 | null;
  group?: GroupV1 | null;
  expectedMarkupVersion: number;
};

/** Placement state of one Feedback item's Markup, reported to the PanelHost. */
export type MarkupStateItem = {
  feedbackId: string;
  /** True when the Area was placed without its Content_Anchors agreeing (Req 19.5). */
  moved: boolean;
  /** Located flag per Group_Item after the Primary_Item, in item order (Req 16.10). */
  groupItemsLocated?: boolean[];
};

/** A Feedback item with its Replies, ordered by `(createdAt, id)` ascending. */
export type ThreadDTO = { feedback: FeedbackDTO; replies: ReplyDTO[] };

/** One entry of the panel feedback list. */
export type PanelFeedbackItem = {
  feedback: FeedbackDTO;
  pinNumber: number;
  /** False for Unlocated_Feedback, which the panel shows with an "Unlocated" badge. */
  located: boolean;
};

// Not extended for Markup edits: a new union member would break exhaustive `switch` statements in
// existing PanelHost implementations. `PanelHost.notifyMarkupEdited` covers that case.
export type FeedbackChangeEvent =
  | { kind: "created"; feedbackId: string }
  | { kind: "reattached"; feedbackId: string }
  | { kind: "status"; feedbackId: string; status: Status }
  | { kind: "reply"; feedbackId: string };

export interface AuthProvider {
  getToken(): Promise<string | null>;
  signIn(): Promise<SignInResult>;
  clearToken(): Promise<void>;
  onChange(cb: (signedIn: boolean) => void): Unsubscribe;
}

export interface ApiClient {
  listPageFeedback(pageUrl: string): Promise<ApiResult<FeedbackDTO[]>>;
  /** `input` may carry optional `area` and `group` (annotation-tools Req 6.1, 16.5). */
  createFeedback(input: CreateFeedbackInput): Promise<ApiResult<FeedbackDTO>>;
  reattach(feedbackId: string, anchor: Anchor): Promise<ApiResult<FeedbackDTO>>;
  getThread(feedbackId: string): Promise<ApiResult<ThreadDTO>>;
  createReply(feedbackId: string, body: string): Promise<ApiResult<ReplyDTO>>;
  setStatus(feedbackId: string, status: Status): Promise<ApiResult<FeedbackDTO>>;
  getMyRole(): Promise<ApiResult<Role>>;
  /**
   * Replaces the Markup with a version check. A stale `expectedMarkupVersion` fails with
   * `kind: "conflict"` and `current`. Without this member, "Edit markup" and "Repaint" are hidden.
   */
  patchMarkup?(feedbackId: string, patch: MarkupPatch): Promise<ApiResult<FeedbackDTO>>;
}

export interface Storage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface PanelHost {
  kind: "bridge" | "in-page";
  showFeedbackList(items: PanelFeedbackItem[]): void;
  openThread(feedbackId: string): void;
  onThreadSelected(cb: (feedbackId: string) => void): Unsubscribe;
  onReattachRequested(cb: (feedbackId: string) => void): Unsubscribe;
  onReviewModeRequested(cb: (on: boolean) => void): Unsubscribe;
  /** `reattachFeedbackId` is set while Review_Mode is in reattach mode for that Feedback. */
  notifyReviewMode(on: boolean, reattachFeedbackId?: string): void;
  notifyFeedbackChanged(ev: FeedbackChangeEvent): void;
  /** Moved and per-item located state of the Page's Markup (annotation-tools Req 19.7). */
  notifyMarkupState?(items: MarkupStateItem[]): void;
  /** A Markup_Edit was saved for this Feedback (annotation-tools Req 17.11). */
  notifyMarkupEdited?(feedbackId: string): void;
  /** The panel asks to start a Markup_Edit (annotation-tools Req 17.1). */
  onMarkupEditRequested?(cb: (feedbackId: string) => void): Unsubscribe;
  /** The panel asks to reattach one Group_Item; `itemIndex` is 1 or higher (Req 16.12). */
  onItemReattachRequested?(cb: (feedbackId: string, itemIndex: number) => void): Unsubscribe;
}
