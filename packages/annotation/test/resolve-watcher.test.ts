// ResolveWatcher basics (Req 15.9, 15.10, 18.4, 18.8). Full throttle coverage is in task 7.8.
import type { Anchor, FeedbackDTO } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initAnnotation } from "../src";
import { createResolveWatcher, RESOLVE_THROTTLE_MS } from "../src/resolve-watcher";
import { PIN_CLASS } from "../src/styles";
import { createUiRoot, isInsideUiRoot } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";
const flushMutations = () => Promise.resolve();

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.querySelectorAll("pinpoint-root").forEach((r) => r.remove());
  document.body.replaceChildren();
});

describe("createResolveWatcher", () => {
  it("runs a leading pass, one trailing pass per interval, ignores the UiRoot and stops on destroy", async () => {
    vi.useFakeTimers();
    const ui = createUiRoot(document);
    let passes = 0;
    const watcher = createResolveWatcher({
      doc: document,
      isExcluded: (node) => isInsideUiRoot(ui, node),
      pass: () => void passes++,
    });

    ui.overlay.appendChild(document.createElement("div"));
    ui.host.setAttribute("data-x", "1");
    await flushMutations();
    expect(passes).toBe(0);

    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    expect(passes).toBe(1);

    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    document.body.setAttribute("data-y", "1");
    await flushMutations();
    expect(passes).toBe(1);
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS);
    expect(passes).toBe(2);
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS);
    expect(passes).toBe(2);

    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    expect(passes).toBe(3);
    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    watcher.destroy();
    vi.advanceTimersByTime(RESOLVE_THROTTLE_MS * 2);
    document.body.appendChild(document.createElement("p"));
    await flushMutations();
    expect(passes).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
    ui.remove();
  });
});

const lateAnchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#late",
  stableAttributes: { id: "late" },
  ariaLabel: null,
  textExcerpt: null,
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 1280,
  viewportHeight: 800,
};

const lateFeedback: FeedbackDTO = {
  id: "fb-late",
  projectId: PROJECT_ID,
  pageId: "page",
  canonicalUrl: "https://example.test/",
  authorId: "u",
  authorName: "U",
  title: "Late",
  body: "Body",
  category: "Other",
  status: "Open",
  anchor: lateAnchor,
  createdAt: "2026-01-01T00:00:00.000Z",
  resolvedAt: null,
  priority: "None",
  environment: null,
  pinNumber: 1,
  contentVersion: 1,
  editedAt: null,
};

describe("ResolveWatcher through initAnnotation", () => {
  it("renders a Pin when the element appears and removes it when the element goes", async () => {
    let shadow: ShadowRoot | undefined;
    const originalAttachShadow = Element.prototype.attachShadow;
    vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
      this: Element,
      init: ShadowRootInit,
    ) {
      shadow = originalAttachShadow.call(this, init);
      return shadow;
    });
    const hosts = testHosts();
    hosts.api.listPageFeedback = () => Promise.resolve({ ok: true, data: [lateFeedback] });
    const handle = initAnnotation({ projectId: PROJECT_ID, ...hosts, document });
    const pin = () => shadow!.querySelector<HTMLButtonElement>(`.${PIN_CLASS}`);
    try {
      handle.setPageUrl("https://example.test/");
      await new Promise((r) => setTimeout(r, 0));
      expect(pin()).toBeNull();

      const button = document.createElement("button");
      button.id = "late";
      document.body.appendChild(button);
      await vi.waitFor(() => expect(pin()).not.toBeNull());
      expect(pin()!.getAttribute("aria-label")).toBe("Pin 1: Late, Open, Priority None");

      button.remove();
      await vi.waitFor(() => expect(pin()).toBeNull(), { timeout: 1000 });

      document.body.appendChild(button);
      await vi.waitFor(
        () => expect(pin()!.getAttribute("aria-label")).toBe("Pin 1: Late, Open, Priority None"),
        {
          timeout: 1000,
        },
      );
    } finally {
      handle.destroy();
    }
  });
});
