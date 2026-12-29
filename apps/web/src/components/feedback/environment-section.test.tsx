// @vitest-environment jsdom
// Environment section examples (Req 3.1 to 3.5).
import type { Anchor, EnvironmentSnapshot } from "@pinpoint/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRegionProvider } from "@/components/ui-state";
import { EnvironmentSection } from "./environment-section";

const URL_ = "https://site.test/pricing";

const env: EnvironmentSnapshot = {
  version: 1,
  browserName: "Chrome",
  browserVersion: "126.0.1",
  osName: "macOS",
  osVersion: "14.5",
  userAgent: "Mozilla/5.0 (Macintosh) Chrome/126.0.1",
  viewportWidth: 1280,
  viewportHeight: 720,
  screenWidth: 1920,
  screenHeight: 1080,
  devicePixelRatio: 2,
  scrollX: 0,
  scrollY: 640,
  language: "en-US",
  timeZone: "Europe/Berlin",
  colorScheme: "dark",
  touchSupport: false,
};

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "#buy",
  stableAttributes: { id: "buy" },
  ariaLabel: null,
  textExcerpt: "Buy",
  relativeX: 0.5,
  relativeY: 0.5,
  viewportWidth: 390,
  viewportHeight: 844,
};

function renderSection(environment: unknown, a: Anchor | null = anchor) {
  return render(
    <LiveRegionProvider>
      <EnvironmentSection environment={environment} canonicalUrl={URL_} anchor={a} />
    </LiveRegionProvider>,
  );
}

function rowValue(label: string): string | null {
  const dt = screen.getByText(label, { selector: "dt" });
  return dt.nextElementSibling?.textContent ?? null;
}

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  cleanup();
});

describe("EnvironmentSection", () => {
  it("lists every captured field", () => {
    renderSection(env);
    expect(screen.getByRole("heading", { name: "Environment" })).toBeTruthy();
    expect(rowValue("Browser")).toBe("Chrome");
    expect(rowValue("Browser version")).toBe("126.0.1");
    expect(rowValue("Operating system")).toBe("macOS");
    expect(rowValue("Viewport width")).toBe("1280");
    expect(rowValue("Device pixel ratio")).toBe("2");
    expect(rowValue("Scroll Y")).toBe("640");
    expect(rowValue("Time zone")).toBe("Europe/Berlin");
    expect(rowValue("Color scheme")).toBe("dark");
    expect(rowValue("Touch support")).toBe("No");
    expect(screen.queryByText("Environment not captured")).toBeNull();
  });

  it("shows Unknown for null fields", () => {
    renderSection({ ...env, browserName: null, scrollX: null, touchSupport: null });
    expect(rowValue("Browser")).toBe("Unknown");
    expect(rowValue("Scroll X")).toBe("Unknown");
    expect(rowValue("Touch support")).toBe("Unknown");
  });

  it("shows the not-captured state with the Anchor viewport for missing or invalid values", () => {
    renderSection(null);
    expect(screen.getByText("Environment not captured")).toBeTruthy();
    expect(rowValue("Viewport")).toBe("390 × 844");
    cleanup();
    renderSection({ ...env, version: 2 });
    expect(screen.getByText("Environment not captured")).toBeTruthy();
  });

  it("shows Unknown viewport for Unlocated_Feedback without a snapshot", () => {
    renderSection(null, null);
    expect(rowValue("Viewport")).toBe("Unknown");
  });

  it("renders markup in values as literal text", () => {
    const { container } = renderSection({ ...env, browserName: "<img src=x onerror=alert(1)>" });
    expect(rowValue("Browser")).toBe("<img src=x onerror=alert(1)>");
    expect(container.querySelector("img")).toBeNull();
  });

  it("copies every field, the user agent and the URL, and announces it", async () => {
    renderSection(env);
    fireEvent.click(screen.getByRole("button", { name: "Copy environment" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0]?.[0] as string;
    expect(text).toContain("Browser: Chrome");
    expect(text).toContain("Touch support: No");
    expect(text).toContain(`User agent: ${env.userAgent}`);
    expect(text).toContain(`Page URL: ${URL_}`);
    const section = screen.getByRole("region", { name: "Environment" });
    await waitFor(() =>
      expect(within(section).getByText("Environment details copied")).toBeTruthy(),
    );
    expect(screen.getByRole("status").textContent).toBe("Environment details copied");
  });

  it("copies the not-captured text with the Anchor viewport", async () => {
    renderSection(null);
    fireEvent.click(screen.getByRole("button", { name: "Copy environment" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toBe(
      `Environment not captured\nViewport: 390 × 844\nPage URL: ${URL_}`,
    );
  });
});
