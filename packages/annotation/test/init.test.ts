import { afterEach, describe, expect, it } from "vitest";
import { AnnotationInitError, initAnnotation, type AnnotationOptions } from "../src";
import { UI_ROOT_TAG } from "../src/ui-root";
import { testHosts } from "./helpers/hosts";

const PROJECT_ID = "6f1c1d3e-2a4b-4c5d-8e9f-0a1b2c3d4e5f";

function options(overrides: Partial<AnnotationOptions> = {}): AnnotationOptions {
  return { projectId: PROJECT_ID, ...testHosts(), ...overrides };
}

function roots(): Element[] {
  return Array.from(document.querySelectorAll(UI_ROOT_TAG));
}

afterEach(() => {
  for (const r of roots()) r.remove();
});

describe("initAnnotation argument validation", () => {
  it.each(["auth", "api", "storage", "panel"] as const)("names a missing %s", (key) => {
    const opts = options({ [key]: undefined });
    expect(() => initAnnotation(opts)).toThrowError(AnnotationInitError);
    try {
      initAnnotation(opts);
    } catch (e) {
      expect((e as AnnotationInitError).missing).toEqual([key]);
      expect((e as Error).message).toContain(key);
    }
    expect(roots()).toHaveLength(0);
  });

  it.each(["", "   ", undefined])("rejects projectId %j", (projectId) => {
    const before = document.documentElement.outerHTML;
    expect(() => initAnnotation(options({ projectId: projectId as string }))).toThrowError(
      /projectId/,
    );
    expect(document.documentElement.outerHTML).toBe(before);
  });

  it("names every missing argument at once", () => {
    let error: unknown;
    try {
      initAnnotation({ projectId: "" } as AnnotationOptions);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(AnnotationInitError);
    expect((error as AnnotationInitError).missing).toEqual([
      "projectId",
      "auth",
      "api",
      "storage",
      "panel",
    ]);
    expect(roots()).toHaveLength(0);
  });
});

describe("UiRoot injection", () => {
  it("appends one <pinpoint-root> with a closed shadow root to documentElement", () => {
    initAnnotation(options());
    const found = roots();
    expect(found).toHaveLength(1);
    const host = found[0] as HTMLElement;
    expect(host.parentNode).toBe(document.documentElement);
    expect(host.shadowRoot).toBeNull();
    expect(host.style.getPropertyValue("position")).toBe("fixed");
    expect(host.style.getPropertyValue("pointer-events")).toBe("none");
    expect(host.style.getPropertyPriority("pointer-events")).toBe("important");
  });

  it("uses an injected document", () => {
    const doc = document.implementation.createHTMLDocument("other");
    initAnnotation(options({ document: doc }));
    expect(doc.querySelectorAll(UI_ROOT_TAG)).toHaveLength(1);
    expect(roots()).toHaveLength(0);
  });
});

describe("AnnotationHandle lifecycle", () => {
  it("enable and disable are idempotent and raise no error", () => {
    const handle = initAnnotation(options());
    expect(() => {
      handle.enable();
      handle.enable();
      handle.disable();
      handle.disable();
      handle.setPageUrl("https://example.test/a");
      handle.setPageUrl("not a url");
    }).not.toThrow();
    expect(roots()).toHaveLength(1);
  });

  it("reports each Review_Mode on/off change, including Escape, to the PanelHost", () => {
    const hosts = testHosts();
    const reported: boolean[] = [];
    hosts.panel.notifyReviewMode = (on) => reported.push(on);
    const handle = initAnnotation(options(hosts));
    handle.enable();
    handle.enable();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    handle.disable();
    handle.enable();
    handle.destroy();
    expect(reported).toEqual([true, false, true, false]);
  });

  it("destroy removes the UiRoot and later calls are no-ops", () => {
    const handle = initAnnotation(options());
    handle.enable();
    handle.destroy();
    expect(roots()).toHaveLength(0);
    expect(() => {
      handle.destroy();
      handle.enable();
      handle.disable();
      handle.setPageUrl("https://example.test/b");
    }).not.toThrow();
    expect(roots()).toHaveLength(0);
  });

  it("setPageUrl requests Feedback only when the Canonical_URL changes", () => {
    const hosts = testHosts();
    const calls: string[] = [];
    hosts.api.listPageFeedback = (url) => {
      calls.push(url);
      return Promise.resolve({ ok: true, data: [] });
    };
    const handle = initAnnotation(options(hosts));
    handle.setPageUrl("https://example.test/a");
    handle.setPageUrl("https://example.test/a#x");
    handle.setPageUrl("not a url");
    handle.setPageUrl("https://example.test/b");
    handle.destroy();
    handle.setPageUrl("https://example.test/c");
    expect(calls).toEqual(["https://example.test/a", "https://example.test/b"]);
  });

  it("leaves host page clicks reaching their targets after destroy", () => {
    const button = document.body.appendChild(document.createElement("button"));
    let clicks = 0;
    button.addEventListener("click", () => clicks++);
    const handle = initAnnotation(options());
    handle.enable();
    handle.destroy();
    button.click();
    expect(clicks).toBe(1);
    button.remove();
  });
});
