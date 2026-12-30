import {
  ENVIRONMENT_VERSION,
  parseUserAgent,
  type EnvironmentSnapshot,
  type ParsedUserAgent,
} from "@pinpoint/shared";

/**
 * Environment_Collector (Req 1). Builds an Environment_Snapshot from the browser APIs listed in
 * the design: `navigator.userAgent`, `navigator.userAgentData`, `navigator.language`,
 * `navigator.maxTouchPoints`, `screen`, `innerWidth/innerHeight`, `scrollX/scrollY`,
 * `devicePixelRatio`, `matchMedia` and `Intl.DateTimeFormat().resolvedOptions().timeZone`.
 * It reads no cookies, storage, form values or page content (Req 1.10).
 *
 * Every read is wrapped so a missing or throwing API yields null (Req 1.7). Numbers are rounded
 * as Req 1.2 and 1.3 say; a value outside the Environment_Schema bounds becomes null, and a string
 * longer than its bound is cut to the bound, so the result always passes `EnvironmentSchema`.
 */

/** How long to wait for high-entropy Client Hints before using the user agent string (Req 1.8). */
export const DEFAULT_HINTS_TIMEOUT_MS = 500;

export type CollectEnvironmentOptions = { hintsTimeoutMs?: number };

type BrandVersion = { brand: string; version: string };

type HighEntropyValues = {
  platform?: string;
  platformVersion?: string;
  fullVersionList?: BrandVersion[];
};

type UserAgentData = {
  platform?: string;
  getHighEntropyValues?: (hints: string[]) => Promise<HighEntropyValues>;
};

type EnvWindow = Window & { Intl?: typeof Intl };

type BrowserFields = ParsedUserAgent;

const MAX_PIXEL_SIZE = 100_000;
const MAX_SCROLL = 10_000_000;
const MAX_PIXEL_RATIO = 16;

/** Runs `read` and returns its result, or null when it throws or returns undefined. */
function safe<T>(read: () => T | null | undefined): T | null {
  try {
    const value = read();
    return value === undefined ? null : value;
  } catch {
    return null;
  }
}

/** A string cut to `max` characters, or null when it is not a non-empty string. */
function boundedString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed.slice(0, max);
}

/** The value rounded to a whole number when it lies in [min, max], and null otherwise. */
function roundedInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  // `Math.round(-0.4)` is -0; store 0 so JSON round trips stay equal.
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return normalized >= min && normalized <= max ? normalized : null;
}

/** The ratio rounded to 2 decimal places when it lies in (0, 16], and null otherwise (Req 1.3). */
function roundedRatio(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 100) / 100;
  return rounded > 0 && rounded <= MAX_PIXEL_RATIO ? rounded : null;
}

const BRAND_NAMES: Record<string, string> = {
  "Microsoft Edge": "Edge",
  Opera: "Opera",
  "Opera GX": "Opera",
  "Google Chrome": "Chrome",
  Chromium: "Chromium",
};

// Brands listed earlier are more specific: Edge and Opera also list Chromium.
const BRAND_PRIORITY = ["Microsoft Edge", "Opera", "Opera GX", "Google Chrome", "Chromium"];

const PLATFORM_NAMES: Record<string, string> = {
  Windows: "Windows",
  macOS: "macOS",
  Linux: "Linux",
  Android: "Android",
  iOS: "iOS",
  "Chrome OS": "ChromeOS",
  ChromeOS: "ChromeOS",
};

/**
 * Windows reports `platformVersion` 13 and above for Windows 11 and 1 to 12 for Windows 10.
 * This maps it to the same names the user agent parser uses.
 */
function windowsVersion(platformVersion: string): string | null {
  const major = Number.parseInt(platformVersion.split(".")[0] ?? "", 10);
  if (!Number.isFinite(major)) return null;
  if (major >= 13) return "11";
  if (major >= 1) return "10";
  return null;
}

/** Browser and OS fields taken from high-entropy Client Hints (Req 1.5). */
function fromHints(values: HighEntropyValues): BrowserFields {
  const list = Array.isArray(values.fullVersionList) ? values.fullVersionList : [];
  let browserName: string | null = null;
  let browserVersion: string | null = null;
  for (const brand of BRAND_PRIORITY) {
    const entry = list.find((item) => item?.brand === brand);
    if (entry) {
      browserName = BRAND_NAMES[brand] ?? null;
      browserVersion = typeof entry.version === "string" ? entry.version : null;
      break;
    }
  }
  const platform = typeof values.platform === "string" ? values.platform : "";
  const osName = PLATFORM_NAMES[platform] ?? (platform.length > 0 ? platform : null);
  const rawVersion = typeof values.platformVersion === "string" ? values.platformVersion : "";
  const osVersion =
    rawVersion.length === 0 ? null : osName === "Windows" ? windowsVersion(rawVersion) : rawVersion;
  return { browserName, browserVersion, osName, osVersion };
}

/** Resolves with the Client Hints values, or null when unavailable, failing or too slow (Req 1.8). */
async function readHints(
  data: UserAgentData | null,
  timeoutMs: number,
): Promise<HighEntropyValues | null> {
  const getValues = safe(() => data?.getHighEntropyValues);
  if (typeof getValues !== "function" || data === null) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const request = Promise.resolve(
      getValues.call(data, ["platform", "platformVersion", "fullVersionList"]),
    ).catch(() => null);
    const values = await Promise.race([request, timeout]);
    return values !== null && typeof values === "object" ? values : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Builds an Environment_Snapshot for `win` (Req 1.1 to 1.8, 1.10). */
export async function collectEnvironment(
  win: Window,
  opts: CollectEnvironmentOptions = {},
): Promise<EnvironmentSnapshot> {
  const w = win as EnvWindow;
  // Viewport and scroll are read synchronously, before any `await`, so they reflect the moment of
  // submission (Req 1.2).
  const viewportWidth = roundedInt(
    safe(() => w.innerWidth),
    1,
    MAX_PIXEL_SIZE,
  );
  const viewportHeight = roundedInt(
    safe(() => w.innerHeight),
    1,
    MAX_PIXEL_SIZE,
  );
  const scrollX = roundedInt(
    safe(() => w.scrollX),
    0,
    MAX_SCROLL,
  );
  const scrollY = roundedInt(
    safe(() => w.scrollY),
    0,
    MAX_SCROLL,
  );
  const screenWidth = roundedInt(
    safe(() => w.screen.width),
    1,
    MAX_PIXEL_SIZE,
  );
  const screenHeight = roundedInt(
    safe(() => w.screen.height),
    1,
    MAX_PIXEL_SIZE,
  );
  const devicePixelRatio = roundedRatio(safe(() => w.devicePixelRatio));
  const userAgent = boundedString(
    safe(() => w.navigator.userAgent),
    512,
  );
  const language = boundedString(
    safe(() => w.navigator.language),
    35,
  );
  const timeZone = boundedString(
    safe(() => w.Intl?.DateTimeFormat().resolvedOptions().timeZone),
    64,
  );
  const colorScheme = safe<"light" | "dark">(() => {
    const query = w.matchMedia("(prefers-color-scheme: dark)");
    if (typeof query?.matches !== "boolean") return null;
    return query.matches ? "dark" : "light";
  });
  const touchSupport = safe(() => {
    const points = w.navigator.maxTouchPoints;
    return typeof points === "number" && !Number.isNaN(points) ? points > 0 : null;
  });
  const userAgentData = safe(
    () => (w.navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData,
  );

  const timeoutMs = opts.hintsTimeoutMs ?? DEFAULT_HINTS_TIMEOUT_MS;
  const hints = await readHints(userAgentData, timeoutMs);
  const parsed: BrowserFields =
    userAgent === null ? emptyBrowserFields() : parseUserAgent(userAgent);
  const hinted: BrowserFields = hints === null ? emptyBrowserFields() : fromHints(hints);

  return {
    version: ENVIRONMENT_VERSION,
    // Client Hints win where they give a value; the user agent string fills the rest (Req 1.5, 1.6).
    browserName: boundedString(hinted.browserName ?? parsed.browserName, 64),
    browserVersion: boundedString(
      hinted.browserName !== null ? hinted.browserVersion : parsed.browserVersion,
      64,
    ),
    osName: boundedString(hinted.osName ?? parsed.osName, 64),
    osVersion: boundedString(hinted.osName !== null ? hinted.osVersion : parsed.osVersion, 64),
    userAgent,
    viewportWidth,
    viewportHeight,
    screenWidth,
    screenHeight,
    devicePixelRatio,
    scrollX,
    scrollY,
    language,
    timeZone,
    colorScheme,
    touchSupport,
  };
}

function emptyBrowserFields(): BrowserFields {
  return { browserName: null, browserVersion: null, osName: null, osVersion: null };
}
