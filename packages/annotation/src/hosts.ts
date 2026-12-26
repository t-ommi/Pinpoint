// Host_Interfaces (Req 32.1). The Annotation_Package reaches authentication, the API, storage
// and the panel only through these interfaces, supplied by the integration (the Widget today,
// a browser extension later).
import type {
  Anchor,
  CreateFeedbackInput,
  FeedbackDTO,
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
  { ok: true; data: T } | { ok: false; kind: ApiErrorKind; message: string; fields?: string[] };

/** A Feedback item with its Replies, ordered by `(createdAt, id)` ascending. */
export type ThreadDTO = { feedback: FeedbackDTO; replies: ReplyDTO[] };

/** One entry of the panel feedback list. */
export type PanelFeedbackItem = {
  feedback: FeedbackDTO;
  pinNumber: number;
  /** False for Unlocated_Feedback, which the panel shows with an "Unlocated" badge. */
  located: boolean;
};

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
  createFeedback(input: CreateFeedbackInput): Promise<ApiResult<FeedbackDTO>>;
  reattach(feedbackId: string, anchor: Anchor): Promise<ApiResult<FeedbackDTO>>;
  getThread(feedbackId: string): Promise<ApiResult<ThreadDTO>>;
  createReply(feedbackId: string, body: string): Promise<ApiResult<ReplyDTO>>;
  setStatus(feedbackId: string, status: Status): Promise<ApiResult<FeedbackDTO>>;
  getMyRole(): Promise<ApiResult<Role>>;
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
}
