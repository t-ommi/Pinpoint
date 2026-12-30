// @vitest-environment jsdom
// Markup states and messages in the Review_Workspace sidebar (annotation-tools Req 9.3, 16.10,
// 16.12, 16.16, 17.1, 17.11, 17.12, 19.7). `fetch` is a stub server; Bridge messages are dispatched
// on `window` as if posted by the iframe, and the iframe's `postMessage` is spied to check what the
// workspace sends. Controller-level gate rules are in src/lib/bridge-controller.behavior.test.ts.
import { createBridgeMessage, type Anchor, type FeedbackDTO } from "@pinpoint/shared";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveRegionProvider } from "@/components/ui-state";
import { ReviewWorkspace } from "./review-workspace";

// The workspace updates the URL with the router (feedback-improvements Req 4.12).
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const PID = "11111111-1111-4111-8111-111111111111";
const SITE = "https://site.test";
const TOKEN = { reviewToken: "header.payload.signature", expiresAt: "2026-01-01T01:00:00.000Z" };
const EDITED_AT = "2026-12-27T10:00:00.000Z";
const MARKUP_TYPES = ["capabilities", "markup.edit.start", "reattach.item.start"];

const anchor: Anchor = {
  version: 1,
  tagName: "section",
  selector: "main > section:nth-of-type(1)",
  stableAttributes: {},
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 720,
};
const area = { version: 1, box: [0.1, 0.2, 0.5, 0.3], shape: [], arrows: [[0.1, 0.2, 0.4, 0.4]] };

const item = (id: string, title: string, createdAt: string): FeedbackDTO => ({
  id,
  projectId: PID,
  pageId: "33333333-3333-4333-8333-333333333333",
  canonicalUrl: `${SITE}/`,
  authorId: "44444444-4444-4444-8444-444444444444",
  authorName: "Ada",
  title,
  body: "Body",
  category: "Bug",
  status: "Open",
  anchor,
  createdAt,
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
  area: null,
  group: null,
  markupVersion: 1,
  markupEditedAt: null,
  canEditMarkup: true,
});
// A: Group_Feedback whose second item is unresolved. B: Area_Feedback that may have moved.
// C: Unlocated_Feedback. D: located, but the User may not change its Markup.
const A: FeedbackDTO = {
  ...item("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Grouped", "2026-01-01T00:00:00.000Z"),
  group: {
    version: 1,
    items: [
      { anchor, area: null },
      { anchor, area },
    ],
  },
};
const B: FeedbackDTO = {
  ...item("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Painted", "2026-01-02T00:00:00.000Z"),
  area,
};
const C = item("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Lost", "2026-01-03T00:00:00.000Z");
const D: FeedbackDTO = {
  ...item("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "Not mine", "2026-01-04T00:00:00.000Z"),
  canEditMarkup: false,
};

const FEEDBACK_STATE = createBridgeMessage("feedback.state", {
  items: [
    { id: A.id, pinNumber: 1, located: true },
    { id: B.id, pinNumber: 2, located: true },
    { id: C.id, pinNumber: 3, located: false },
    { id: D.id, pinNumber: 4, located: true },
  ],
});
const MARKUP_STATE = createBridgeMessage("feedback.markupState", {
  items: [
    { id: A.id, moved: false, groupItems: [{ located: true }, { located: false }] },
    { id: B.id, moved: true },
  ],
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

let listItems: FeedbackDTO[];
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  listItems = [A, B, C, D];
  fetchMock = vi.fn(async (input: string) => {
    if (input.endsWith("/review-token")) return json(TOKEN);
    if (input.includes("/feedback?pageUrl=")) return json({ items: listItems });
    return json({ items: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

async function connectedWorkspace() {
  const view = render(
    <LiveRegionProvider>
      <ReviewWorkspace
        projectId={PID}
        projectName="Demo site"
        baseUrl={`${SITE}/`}
        allowedOrigins={[]}
        role="Reviewer"
        initialUrl={`${SITE}/`}
        initialThreadId={null}
      />
    </LiveRegionProvider>,
  );
  const frame = view.container.querySelector("iframe") as HTMLIFrameElement;
  const posted = vi
    .spyOn(frame.contentWindow as Window, "postMessage")
    .mockImplementation(() => {});
  const deliver = (data: unknown) =>
    act(() => {
      window.dispatchEvent(
        Object.assign(new Event("message"), { data, origin: SITE, source: frame.contentWindow }),
      );
    });
  await flush();
  deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
  await flush();
  deliver(FEEDBACK_STATE);
  const sentTypes = () => posted.mock.calls.map(([m]) => (m as { type: string }).type);
  return { posted, deliver, sentTypes };
}

const entry = (title: string) =>
  screen.getByText(title, { selector: "span" }).closest("li") as HTMLElement;
const openThread = async (title: string) => {
  fireEvent.click(within(entry(title)).getByRole("button", { expanded: false }));
  await flush();
};
const turnOnReviewMode = () => fireEvent.click(screen.getByRole("switch", { name: /Review mode/ }));

describe("ReviewWorkspace with a Widget that never announces capabilities (Req 9.3)", () => {
  it("offers no Markup controls and sends no new message type", async () => {
    const { sentTypes } = await connectedWorkspace();
    turnOnReviewMode();
    for (const title of ["Grouped", "Painted", "Not mine"]) {
      await openThread(title);
      expect(screen.queryByRole("button", { name: "Edit markup" })).toBeNull();
    }
    expect(screen.queryByText("May have moved")).toBeNull();
    // The whole-Feedback Reattach of the mvp still works for Unlocated_Feedback.
    expect(screen.getAllByRole("button", { name: /^Reattach/ })).toHaveLength(1);
    expect(sentTypes()).toEqual(
      expect.arrayContaining(["handshake.ack", "thread.select", "reviewMode.set"]),
    );
    expect(sentTypes().filter((t) => MARKUP_TYPES.includes(t))).toEqual([]);
  });
});

describe("ReviewWorkspace with a Markup-capable Widget", () => {
  async function capableWorkspace() {
    const t = await connectedWorkspace();
    expect(t.sentTypes()).not.toContain("capabilities");
    t.deliver(createBridgeMessage("capabilities", { markup: 1 }));
    t.deliver(MARKUP_STATE);
    return t;
  }

  it("replies with capabilities only after the Widget's announcement", async () => {
    const { posted, sentTypes } = await capableWorkspace();
    expect(sentTypes().filter((t) => t === "capabilities")).toHaveLength(1);
    expect(posted).toHaveBeenCalledWith(createBridgeMessage("capabilities", { markup: 1 }), SITE);
  });

  it("shows May have moved in the list and in the open thread (Req 19.7)", async () => {
    await capableWorkspace();
    expect(within(entry("Painted")).getByText("May have moved")).toBeTruthy();
    expect(within(entry("Grouped")).queryByText("May have moved")).toBeNull();
    await openThread("Painted");
    expect(within(entry("Painted")).getByText(/marked content may have moved/)).toBeTruthy();
  });

  it("marks an unresolved Group_Item Unlocated and reattaches it (Req 16.10, 16.12)", async () => {
    const { posted } = await capableWorkspace();
    // The Feedback itself is located, so the list shows no whole-Feedback Unlocated badge.
    expect(within(entry("Grouped")).queryByText("Unlocated")).toBeNull();
    await openThread("Grouped");
    const items = within(screen.getByRole("list", { name: "Unlocated items" }));
    expect(items.getAllByRole("listitem")).toHaveLength(1);
    expect(items.getByText("Item 1.3")).toBeTruthy();
    expect(items.getByText("Unlocated")).toBeTruthy();
    fireEvent.click(items.getByRole("button", { name: "Reattach Item 1.3 of “Grouped”" }));
    expect(posted).toHaveBeenLastCalledWith(
      createBridgeMessage("reattach.item.start", { feedbackId: A.id, itemIndex: 2 }),
      SITE,
    );
  });

  it("sends markup.edit.start from Edit markup while Review_Mode is on (Req 17.1)", async () => {
    const { posted } = await capableWorkspace();
    await openThread("Painted");
    // Review_Mode is off: no Edit markup yet.
    expect(screen.queryByRole("button", { name: "Edit markup" })).toBeNull();
    turnOnReviewMode();
    fireEvent.click(screen.getByRole("button", { name: "Edit markup" }));
    expect(posted).toHaveBeenLastCalledWith(
      createBridgeMessage("markup.edit.start", { feedbackId: B.id }),
      SITE,
    );
  });

  it("offers no Edit markup for Unlocated_Feedback or without canEditMarkup (Req 17.1, 17.12)", async () => {
    await capableWorkspace();
    turnOnReviewMode();
    await openThread("Lost");
    expect(screen.queryByRole("button", { name: "Edit markup" })).toBeNull();
    await openThread("Not mine");
    expect(screen.queryByRole("button", { name: "Edit markup" })).toBeNull();
  });

  it("refetches the list on feedback.markupEdited and shows Markup edited (Req 17.11)", async () => {
    const { deliver } = await capableWorkspace();
    await openThread("Painted");
    expect(within(entry("Painted")).queryByText(/Markup edited/)).toBeNull();
    const listCalls = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes("/feedback?pageUrl=")).length;
    const before = listCalls();
    listItems = [A, { ...B, markupVersion: 2, markupEditedAt: EDITED_AT }, C, D];
    deliver(createBridgeMessage("feedback.markupEdited", { feedbackId: B.id }));
    await flush();
    expect(listCalls()).toBe(before + 1);
    const edited = within(entry("Painted")).getByText(/Markup edited/);
    expect(edited.querySelector("time")?.getAttribute("dateTime")).toBe(EDITED_AT);
  });

  it("forgets the capabilities when the iframe sends a new handshake", async () => {
    const { deliver, sentTypes } = await capableWorkspace();
    deliver(createBridgeMessage("handshake.request", { pageUrl: `${SITE}/` }));
    await flush();
    deliver(FEEDBACK_STATE);
    turnOnReviewMode();
    await openThread("Painted");
    expect(screen.queryByRole("button", { name: "Edit markup" })).toBeNull();
    expect(screen.queryByText("May have moved")).toBeNull();
    expect(sentTypes().filter((t) => t === "markup.edit.start")).toEqual([]);
  });
});
