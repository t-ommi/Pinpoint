// API helpers for the Acceptance_Suite (Req 34). Every request uses a path relative to
// E2E_APP_URL (the APIRequestContext baseURL), so the same helpers run locally and against the
// deployed app; no domain is written here (Req 2.6).
//
// An `ApiClient` wraps one APIRequestContext, which holds one User's Session cookie. Requests
// are sent without an `Origin` header, which the app treats like a same-origin request, so the
// Session counts (Req 9.8). Typed helpers throw on an unexpected status with the method, path,
// status and error code only: response bodies can hold Invite_Links or Review_Tokens, so they are
// never put into error messages.
import { request as playwrightRequest } from "@playwright/test";
import type { APIRequestContext, APIResponse } from "@playwright/test";
import type {
  Anchor,
  Category,
  FeedbackDTO,
  ListResponse,
  ReplyDTO,
  ReviewTokenResponse,
  Role,
  SelectablePriority,
  Status,
} from "@pinpoint/shared";
import { e2eUrls } from "../../playwright.config";

/** A User the suite registered, with the password it chose. */
export type Account = { id: string; name: string; email: string; password: string };

/** `ProjectDTO` from apps/web/src/server/services/projects.ts. */
export type ProjectDTO = {
  id: string;
  name: string;
  baseUrl: string;
  allowedOrigins: string[];
  archivedAt: string | null;
  createdAt: string;
  role: Role;
};

/** `InviteDTO` from apps/web/src/server/services/invites.ts. */
export type InviteDTO = {
  id: string;
  projectId: string;
  email: string;
  role: Role;
  expiresAt: string;
  createdAt: string;
};

/** `CreatedInviteDTO` from apps/web/src/server/services/invites.ts. */
export type CreatedInviteDTO = InviteDTO & { inviteLink: string };

/** The `POST /api/projects/:projectId/feedback` body (`CreateFeedbackInput`). */
export type CreateFeedbackBody = {
  pageUrl: string;
  title: string;
  body: string;
  category: Category;
  anchor: Anchor;
  /** A Selectable_Priority (Req 5.6). */
  priority?: SelectablePriority;
};

export type AcceptedInviteDTO = { projectId: string; role: Role };

export type FeedbackListQuery = Partial<
  Record<"pageUrl" | "status" | "category" | "authorId" | "pageId" | "cursor", string>
>;

/** Session cookie names set by Auth.js, plain or `__Secure-`, possibly chunked. */
const SESSION_COOKIE = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

/** Throws unless `res` has one of the `expected` statuses. Never includes the body. */
export async function expectStatus(
  res: APIResponse,
  expected: number | readonly number[],
  label: string,
): Promise<void> {
  const allowed = typeof expected === "number" ? [expected] : expected;
  if (allowed.includes(res.status())) return;
  let code = "";
  try {
    const body = (await res.json()) as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string") code = ` (${body.error.code})`;
  } catch {
    // Not JSON; the status is enough.
  }
  throw new Error(`${label}: expected HTTP ${allowed.join(" or ")}, got ${res.status()}${code}.`);
}

/** The token at the end of an Invite_Link (`<APP_URL>/invite/<token>`). */
export function inviteTokenFromLink(inviteLink: string): string {
  const segments = new URL(inviteLink).pathname.split("/");
  const token = segments.at(-1) ?? "";
  if (segments.at(-2) !== "invite" || token === "") throw new Error("Not an Invite_Link.");
  return decodeURIComponent(token);
}

/** A new cookie jar on E2E_APP_URL with no Session. Dispose it, or use `ApiClient.dispose`. */
export function newAppRequestContext(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: e2eUrls.appUrl });
}

export class ApiClient {
  constructor(readonly request: APIRequestContext) {}

  /** Registers a User (`POST /api/auth/register`); the response signs this context in. */
  static async register(input: Omit<Account, "id">): Promise<{ api: ApiClient; account: Account }> {
    const api = new ApiClient(await newAppRequestContext());
    try {
      const res = await api.request.post("/api/auth/register", { data: input });
      await expectStatus(res, 201, "POST /api/auth/register");
      const body = (await res.json()) as { user: { id: string } };
      await api.assertSignedIn();
      return { api, account: { ...input, id: body.user.id } };
    } catch (error) {
      await api.dispose();
      throw error;
    }
  }

  /** A new context signed in through the Auth.js credentials flow. */
  static async signIn(email: string, password: string): Promise<ApiClient> {
    const api = new ApiClient(await newAppRequestContext());
    try {
      await api.signIn(email, password);
      return api;
    } catch (error) {
      await api.dispose();
      throw error;
    }
  }

  /**
   * Auth.js credentials sign-in: fetch the CSRF token (which also sets its cookie), then post the
   * credentials form to the callback. Success and failure are both redirects; a failure points
   * at `/login?error=...`, and only a success sets the Session cookie.
   */
  async signIn(email: string, password: string): Promise<void> {
    const csrfRes = await this.request.get("/api/auth/csrf");
    await expectStatus(csrfRes, 200, "GET /api/auth/csrf");
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    const res = await this.request.post("/api/auth/callback/credentials", {
      form: { email, password, csrfToken, callbackUrl: "/projects" },
      maxRedirects: 0,
    });
    await expectStatus(res, [302, 303], "POST /api/auth/callback/credentials");
    const location = res.headers()["location"] ?? "";
    if (new URL(location, e2eUrls.appUrl).searchParams.has("error")) {
      throw new Error("Sign-in was rejected by the credentials provider.");
    }
    await this.assertSignedIn();
  }

  /** Throws unless this context holds an Auth.js Session cookie. */
  async assertSignedIn(): Promise<void> {
    const { cookies } = await this.request.storageState();
    if (!cookies.some((c) => SESSION_COOKIE.test(c.name))) {
      throw new Error("No Session cookie was set.");
    }
  }

  /** Cookies and origins for `browser.newContext({ storageState })`. */
  storageState() {
    return this.request.storageState();
  }

  dispose(): Promise<void> {
    return this.request.dispose();
  }

  // --- Projects ----------------------------------------------------------------------------

  async createProject(input: { name: string; baseUrl: string }): Promise<ProjectDTO> {
    const res = await this.request.post("/api/projects", { data: input });
    await expectStatus(res, 201, "POST /api/projects");
    return (await res.json()) as ProjectDTO;
  }

  async updateProject(
    projectId: string,
    input: { name: string; baseUrl: string; allowedOrigins: string[] },
  ): Promise<ProjectDTO> {
    const path = `/api/projects/${projectId}`;
    const res = await this.request.patch(path, { data: input });
    await expectStatus(res, 200, `PATCH ${path}`);
    return (await res.json()) as ProjectDTO;
  }

  async listProjects(): Promise<ProjectDTO[]> {
    const res = await this.request.get("/api/projects");
    await expectStatus(res, 200, "GET /api/projects");
    return ((await res.json()) as ListResponse<ProjectDTO>).items;
  }

  // --- Invites -----------------------------------------------------------------------------

  async createInvite(
    projectId: string,
    input: { email: string; role: Exclude<Role, "Owner"> },
  ): Promise<CreatedInviteDTO> {
    const path = `/api/projects/${projectId}/invites`;
    const res = await this.request.post(path, { data: input });
    await expectStatus(res, 201, `POST ${path}`);
    return (await res.json()) as CreatedInviteDTO;
  }

  /** Pending Invites of a Project (`GET /api/projects/:projectId/invites`, Owner only). */
  async listInvites(projectId: string): Promise<InviteDTO[]> {
    const path = `/api/projects/${projectId}/invites`;
    const res = await this.request.get(path);
    await expectStatus(res, 200, `GET ${path}`);
    return ((await res.json()) as ListResponse<InviteDTO>).items;
  }

  /** Accepts an Invite by its Invite_Link or raw token. */
  async acceptInvite(inviteLinkOrToken: string): Promise<AcceptedInviteDTO> {
    const token = URL.canParse(inviteLinkOrToken)
      ? inviteTokenFromLink(inviteLinkOrToken)
      : inviteLinkOrToken;
    const res = await this.request.post(`/api/invites/${encodeURIComponent(token)}/accept`);
    await expectStatus(res, 200, "POST /api/invites/:token/accept");
    return (await res.json()) as AcceptedInviteDTO;
  }

  // --- Review_Token ------------------------------------------------------------------------

  /** `POST /api/projects/:projectId/review-token` with this context's Session (Req 8.1). */
  async reviewToken(projectId: string): Promise<ReviewTokenResponse> {
    const path = `/api/projects/${projectId}/review-token`;
    const res = await this.request.post(path);
    await expectStatus(res, 200, `POST ${path}`);
    return (await res.json()) as ReviewTokenResponse;
  }

  // --- Feedback ----------------------------------------------------------------------------

  async listFeedback(projectId: string, query: FeedbackListQuery = {}): Promise<FeedbackDTO[]> {
    const path = `/api/projects/${projectId}/feedback`;
    const res = await this.request.get(path, { params: query });
    await expectStatus(res, 200, `GET ${path}`);
    return ((await res.json()) as ListResponse<FeedbackDTO>).items;
  }

  async getFeedback(projectId: string, feedbackId: string): Promise<FeedbackDTO> {
    const path = `/api/projects/${projectId}/feedback/${feedbackId}`;
    const res = await this.request.get(path);
    await expectStatus(res, 200, `GET ${path}`);
    return (await res.json()) as FeedbackDTO;
  }

  /** Creates Feedback with this context's Session, as the Widget would with a Review_Token. */
  async createFeedback(projectId: string, input: CreateFeedbackBody): Promise<FeedbackDTO> {
    const path = `/api/projects/${projectId}/feedback`;
    const res = await this.request.post(path, { data: { priority: "Low", ...input } });
    await expectStatus(res, 201, `POST ${path}`);
    return (await res.json()) as FeedbackDTO;
  }

  async listReplies(projectId: string, feedbackId: string): Promise<ReplyDTO[]> {
    const path = `/api/projects/${projectId}/feedback/${feedbackId}/replies`;
    const res = await this.request.get(path);
    await expectStatus(res, 200, `GET ${path}`);
    return ((await res.json()) as ListResponse<ReplyDTO>).items;
  }

  async createReply(projectId: string, feedbackId: string, body: string): Promise<ReplyDTO> {
    const path = `/api/projects/${projectId}/feedback/${feedbackId}/replies`;
    const res = await this.request.post(path, { data: { body } });
    await expectStatus(res, 201, `POST ${path}`);
    return (await res.json()) as ReplyDTO;
  }

  /** `PATCH` a Feedback Status. Returns the raw response so 403 and 404 can be asserted. */
  patchFeedbackStatus(projectId: string, feedbackId: string, status: Status): Promise<APIResponse> {
    return this.request.patch(`/api/projects/${projectId}/feedback/${feedbackId}`, {
      data: { status },
    });
  }
}
