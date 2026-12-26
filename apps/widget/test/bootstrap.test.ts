import { afterEach, describe, expect, it } from "vitest";
import { bootstrap, hasWidgetInstance, type WidgetInstance } from "../src/bootstrap";
import { tokenKey } from "../src/storage";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
let instance: WidgetInstance | null = null;

function addScript(): HTMLScriptElement {
  const script = document.createElement("script");
  script.src = "https://app.example.test/widget.js";
  script.setAttribute("data-project-id", ` ${PROJECT_ID} `);
  document.head.append(script);
  return script;
}

afterEach(() => {
  instance?.destroy();
  instance = null;
  sessionStorage.clear();
  document.head.replaceChildren();
});

describe("widget bootstrap (smoke)", () => {
  it("renders a signed-out launcher and sends no request without a token", () => {
    const calls: string[] = [];
    instance = bootstrap({
      window,
      currentScript: addScript(),
      fetch: (async (url: string) => {
        calls.push(url);
        return new Response("{}");
      }) as unknown as typeof fetch,
    });
    expect(instance).not.toBeNull();
    expect(instance?.projectId).toBe(PROJECT_ID);
    expect(instance?.apiOrigin).toBe("https://app.example.test");
    expect(document.querySelectorAll("pinpoint-launcher")).toHaveLength(1);
    expect(instance?.launcher.state).toBe("signed-out");
    expect(calls).toHaveLength(0);
    expect(hasWidgetInstance(window)).toBe(true);
  });

  it("loads the current Page with a stored token and starts Review_Mode from the launcher", async () => {
    sessionStorage.setItem(tokenKey(PROJECT_ID), "tok");
    const calls: string[] = [];
    instance = bootstrap({
      window,
      currentScript: addScript(),
      fetch: (async (url: string) => {
        calls.push(url);
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(instance?.launcher.state).toBe("ready");
    expect(calls[0]).toContain(`/api/projects/${PROJECT_ID}/feedback?pageUrl=`);
    instance?.launcher.button.click();
    expect(instance?.launcher.state).toBe("reviewing");
    instance?.launcher.button.click();
    expect(instance?.launcher.state).toBe("ready");
  });

  it("returns the launcher to ready when Escape turns Review_Mode off in the page", () => {
    sessionStorage.setItem(tokenKey(PROJECT_ID), "tok");
    instance = bootstrap({
      window,
      currentScript: addScript(),
      fetch: (async () =>
        new Response(JSON.stringify({ items: [] }), { status: 200 })) as unknown as typeof fetch,
    });
    instance?.launcher.button.click();
    expect(instance?.launcher.state).toBe("reviewing");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(instance?.launcher.state).toBe("ready");
    expect(instance?.launcher.button.getAttribute("aria-pressed")).toBe("false");
  });

  it("destroy removes every Pinpoint element and releases the guard", () => {
    instance = bootstrap({ window, currentScript: addScript() });
    instance?.destroy();
    instance = null;
    expect(document.querySelector("pinpoint-launcher")).toBeNull();
    expect(document.querySelector("pinpoint-root")).toBeNull();
    expect(hasWidgetInstance(window)).toBe(false);
  });
});
