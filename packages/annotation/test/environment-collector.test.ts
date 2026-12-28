// Req 1.1 to 1.8, 1.10: Environment_Collector examples for Client Hints, the user agent fallback,
// the Client Hints timeout, and the APIs it is allowed to read.
import { EnvironmentSchema } from "@pinpoint/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectEnvironment } from "../src/environment-collector";

const CHROME_WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const FIREFOX_MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:127.0) Gecko/20100101 Firefox/127.0";

type FakeOptions = {
  userAgent?: string;
  userAgentData?: unknown;
  dark?: boolean;
};

/** A simulated window that records every property path read from it. */
function fakeWindow(opts: FakeOptions = {}): { win: Window; reads: string[] } {
  const reads: string[] = [];
  const track = <T extends object>(target: T, prefix: string): T =>
    new Proxy(target, {
      get(obj, key, receiver) {
        const path = `${prefix}${String(key)}`;
        reads.push(path);
        const value = Reflect.get(obj, key, receiver) as unknown;
        return value !== null && typeof value === "object" && !Array.isArray(value)
          ? track(value as object, `${path}.`)
          : value;
      },
    });
  const navigator: Record<string, unknown> = {
    userAgent: opts.userAgent ?? CHROME_WINDOWS_UA,
    language: "en-GB",
    maxTouchPoints: 0,
  };
  if (opts.userAgentData !== undefined) navigator.userAgentData = opts.userAgentData;
  const raw = {
    innerWidth: 1280.4,
    innerHeight: 719.6,
    scrollX: 0.2,
    scrollY: 1500.5,
    devicePixelRatio: 1.256,
    screen: { width: 1920, height: 1080 },
    navigator,
    Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: "Europe/London" }) }) },
    matchMedia: (query: string) => ({ matches: query.includes("dark") && opts.dark === true }),
    document: { cookie: "secret=1", title: "Page" },
    localStorage: { getItem: () => "secret" },
    sessionStorage: { getItem: () => "secret" },
    indexedDB: {},
  };
  return { win: track(raw, "") as unknown as Window, reads };
}

function hintsData(values: unknown, delayMs = 0): unknown {
  return {
    platform: "Windows",
    getHighEntropyValues: () =>
      new Promise((resolve) => setTimeout(() => resolve(values), delayMs)),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("collectEnvironment", () => {
  it("takes browser and OS from high-entropy Client Hints", async () => {
    const { win } = fakeWindow({
      userAgentData: hintsData({
        platform: "Windows",
        platformVersion: "15.0.0",
        fullVersionList: [
          { brand: "Not/A)Brand", version: "8.0.0.0" },
          { brand: "Chromium", version: "126.0.6478.127" },
          { brand: "Microsoft Edge", version: "126.0.2592.87" },
        ],
      }),
      dark: true,
    });
    const env = await collectEnvironment(win);
    expect(EnvironmentSchema.parse(env)).toEqual(env);
    expect(env).toEqual({
      version: 1,
      browserName: "Edge",
      browserVersion: "126.0.2592.87",
      osName: "Windows",
      osVersion: "11",
      userAgent: CHROME_WINDOWS_UA,
      viewportWidth: 1280,
      viewportHeight: 720,
      screenWidth: 1920,
      screenHeight: 1080,
      devicePixelRatio: 1.26,
      scrollX: 0,
      scrollY: 1501,
      language: "en-GB",
      timeZone: "Europe/London",
      colorScheme: "dark",
      touchSupport: false,
    });
  });

  it("falls back to the user agent string without Client Hints", async () => {
    const { win } = fakeWindow({ userAgent: FIREFOX_MAC_UA });
    const env = await collectEnvironment(win);
    expect(env).toMatchObject({
      browserName: "Firefox",
      browserVersion: "127.0",
      osName: "macOS",
      osVersion: "14.5",
      colorScheme: "light",
    });
    expect(EnvironmentSchema.safeParse(env).success).toBe(true);
  });

  it("falls back to the user agent string when Client Hints reject", async () => {
    const { win } = fakeWindow({
      userAgentData: { getHighEntropyValues: () => Promise.reject(new Error("denied")) },
    });
    const env = await collectEnvironment(win);
    expect(env).toMatchObject({
      browserName: "Chrome",
      browserVersion: "126.0.0.0",
      osName: "Windows",
      osVersion: "10",
    });
  });

  it("falls back to the user agent string when Client Hints take longer than the timeout", async () => {
    vi.useFakeTimers();
    const { win } = fakeWindow({
      userAgentData: hintsData(
        { platform: "Linux", fullVersionList: [{ brand: "Google Chrome", version: "999.0" }] },
        10_000,
      ),
    });
    const pending = collectEnvironment(win);
    await vi.advanceTimersByTimeAsync(500);
    const env = await pending;
    expect(env).toMatchObject({
      browserName: "Chrome",
      browserVersion: "126.0.0.0",
      osName: "Windows",
    });
  });

  it("reads viewport and scroll before awaiting Client Hints", async () => {
    vi.useFakeTimers();
    const { win } = fakeWindow({
      userAgentData: hintsData({ platform: "Windows", fullVersionList: [] }, 100),
    });
    const pending = collectEnvironment(win);
    // The page scrolls while the hints are pending; the snapshot keeps the submit-time value.
    (win as unknown as { scrollY: number }).scrollY = 9999;
    await vi.advanceTimersByTimeAsync(100);
    expect((await pending).scrollY).toBe(1501);
  });

  it("sets fields to null when their APIs are missing or throw", async () => {
    const win = {
      get innerWidth(): number {
        throw new Error("blocked");
      },
      innerHeight: Number.NaN,
      scrollX: -5,
      scrollY: 20_000_000,
      devicePixelRatio: 0,
      navigator: {},
      matchMedia: () => {
        throw new Error("no media");
      },
    } as unknown as Window;
    const env = await collectEnvironment(win);
    expect(EnvironmentSchema.safeParse(env).success).toBe(true);
    expect(env).toEqual({
      version: 1,
      browserName: null,
      browserVersion: null,
      osName: null,
      osVersion: null,
      userAgent: null,
      viewportWidth: null,
      viewportHeight: null,
      screenWidth: null,
      screenHeight: null,
      devicePixelRatio: null,
      scrollX: null,
      scrollY: null,
      language: null,
      timeZone: null,
      colorScheme: null,
      touchSupport: null,
    });
  });

  it("reads no cookies, storage, form values or page content", async () => {
    const { win, reads } = fakeWindow({
      userAgentData: hintsData({
        platform: "macOS",
        platformVersion: "14.5.0",
        fullVersionList: [],
      }),
    });
    await collectEnvironment(win);
    const forbidden = reads.filter((path) =>
      /^(document|localStorage|sessionStorage|indexedDB|caches|cookieStore)\b|cookie/.test(path),
    );
    expect(forbidden).toEqual([]);
  });
});
