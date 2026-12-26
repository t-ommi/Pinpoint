// @vitest-environment jsdom
// Basic checks for the Project settings page parts (Req 5.5, 5.9, 22.2). Fuller Dashboard
// component tests are in task 14.10.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveRegionProvider } from "@/components/ui-state";

import { CopyButton } from "./copy-button";
import { SettingsForm } from "./settings-form";
import { originErrorMessage, validateSettings, widgetSnippet } from "./settings-logic";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));

const PROJECT_ID = "0b7e6f1e-3c1a-4d8b-9a55-6b8f2f3f9e10";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("widgetSnippet", () => {
  it("builds the script tag from APP_URL and the Project ID", () => {
    expect(widgetSnippet("https://pinpoint.t-cheung.com/", PROJECT_ID)).toBe(
      `<script src="https://pinpoint.t-cheung.com/widget.js" data-project-id="${PROJECT_ID}" defer></script>`,
    );
    expect(widgetSnippet("http://localhost:3000", PROJECT_ID)).toContain(
      'src="http://localhost:3000/widget.js"',
    );
  });
});

describe("validateSettings", () => {
  const valid = { name: " Site ", baseUrl: "https://example.com/", allowedOrigins: [] as string[] };

  it("accepts valid entries and trims them", () => {
    const result = validateSettings({
      ...valid,
      allowedOrigins: [" https://Example.com ", "http://localhost:3000"],
    });
    expect(result).toEqual({
      ok: true,
      body: {
        name: "Site",
        baseUrl: "https://example.com/",
        allowedOrigins: ["https://Example.com", "http://localhost:3000"],
      },
    });
  });

  it("marks each invalid entry and rejects the submission", () => {
    const result = validateSettings({
      ...valid,
      allowedOrigins: ["https://ok.com", "https://a.com/path", "https://*.a.com", "ftp://a.com"],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.origins).toEqual([
      null,
      originErrorMessage("not_an_origin"),
      originErrorMessage("wildcard"),
      originErrorMessage("unsupported_scheme"),
    ]);
  });

  it("rejects zero and more than 20 entries", () => {
    for (const allowedOrigins of [[], Array.from({ length: 21 }, (_, i) => `https://s${i}.com`)]) {
      const result = validateSettings({ ...valid, allowedOrigins });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.originCount).not.toBeNull();
    }
  });
});

describe("SettingsForm", () => {
  it("shows a message beside the invalid entry and sends nothing", () => {
    render(
      <LiveRegionProvider>
        <SettingsForm
          projectId={PROJECT_ID}
          initial={{
            name: "Site",
            baseUrl: "https://example.com",
            allowedOrigins: ["https://example.com"],
          }}
        />
      </LiveRegionProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add origin" }));
    fireEvent.change(screen.getByLabelText("Allowed origin 2"), {
      target: { value: "https://example.com/path?q=1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    const second = screen.getByLabelText("Allowed origin 2");
    expect(second.getAttribute("aria-invalid")).toBe("true");
    const describedBy = second.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy as string)?.textContent).toBe(
      originErrorMessage("not_an_origin"),
    );
    expect(screen.getByLabelText("Allowed origin 1").getAttribute("aria-invalid")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function CopyHarness({ text }: { text: string }) {
  const ref = useRef<HTMLElement>(null);
  return (
    <LiveRegionProvider>
      <code ref={ref}>{text}</code>
      <CopyButton text={text} targetRef={ref} label="Copy link" copiedMessage="Link copied." />
    </LiveRegionProvider>
  );
}

describe("CopyButton", () => {
  it("copies the text and shows and announces a confirmation", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<CopyHarness text="https://app.test/invite/abc" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    });
    expect(writeText).toHaveBeenCalledWith("https://app.test/invite/abc");
    expect(screen.getAllByText("Link copied.").length).toBe(2); // visible text and live region
  });

  it("selects the text when the clipboard write fails", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("denied"))) },
    });
    render(<CopyHarness text="snippet-text" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    });
    expect(window.getSelection()?.toString()).toBe("snippet-text");
    expect(screen.getAllByText(/Could not copy automatically/).length).toBeGreaterThan(0);
  });
});
