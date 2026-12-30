import { describe, expect, it } from "vitest";
import { parseUserAgent, type ParsedUserAgent } from "../src/index";

// Requirements 1.6, 1.7: real user agent strings for the supported browsers and OSes.
const CASES: { label: string; ua: string; expected: ParsedUserAgent }[] = [
  {
    label: "Chrome on Windows",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.91 Safari/537.36",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.6367.91",
      osName: "Windows",
      osVersion: "10",
    },
  },
  {
    label: "Edge on Windows",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.2478.67",
    expected: {
      browserName: "Edge",
      browserVersion: "124.0.2478.67",
      osName: "Windows",
      osVersion: "10",
    },
  },
  {
    label: "Firefox on Windows",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:125.0) Gecko/20100101 Firefox/125.0",
    expected: {
      browserName: "Firefox",
      browserVersion: "125.0",
      osName: "Windows",
      osVersion: "10",
    },
  },
  {
    label: "Opera on Windows",
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 OPR/109.0.0.0",
    expected: {
      browserName: "Opera",
      browserVersion: "109.0.0.0",
      osName: "Windows",
      osVersion: "10",
    },
  },
  {
    label: "Safari on macOS",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Safari/605.1.15",
    expected: {
      browserName: "Safari",
      browserVersion: "17.4.1",
      osName: "macOS",
      osVersion: "10.15.7",
    },
  },
  {
    label: "Chrome on macOS",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.0.0",
      osName: "macOS",
      osVersion: "10.15.7",
    },
  },
  {
    label: "Firefox on macOS",
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:125.0) Gecko/20100101 Firefox/125.0",
    expected: {
      browserName: "Firefox",
      browserVersion: "125.0",
      osName: "macOS",
      osVersion: "14.4",
    },
  },
  {
    label: "Chrome on Linux",
    ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.0.0",
      osName: "Linux",
      osVersion: null,
    },
  },
  {
    label: "Firefox on Linux",
    ua: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0",
    expected: { browserName: "Firefox", browserVersion: "125.0", osName: "Linux", osVersion: null },
  },
  {
    label: "Chrome on Android",
    ua: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.6367.82",
      osName: "Android",
      osVersion: "14",
    },
  },
  {
    label: "Edge on Android",
    ua: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 EdgA/124.0.2478.64",
    expected: {
      browserName: "Edge",
      browserVersion: "124.0.2478.64",
      osName: "Android",
      osVersion: "10",
    },
  },
  {
    label: "Firefox on Android",
    ua: "Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0",
    expected: {
      browserName: "Firefox",
      browserVersion: "125.0",
      osName: "Android",
      osVersion: "14",
    },
  },
  {
    label: "Opera on Android",
    ua: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Mobile Safari/537.36 OPR/81.1.4292.78446",
    expected: {
      browserName: "Opera",
      browserVersion: "81.1.4292.78446",
      osName: "Android",
      osVersion: "10",
    },
  },
  {
    label: "Safari on iPhone",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1",
    expected: {
      browserName: "Safari",
      browserVersion: "17.4.1",
      osName: "iOS",
      osVersion: "17.4.1",
    },
  },
  {
    label: "Safari on iPad",
    ua: "Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    expected: { browserName: "Safari", browserVersion: "17.4", osName: "iOS", osVersion: "17.4" },
  },
  {
    label: "Chrome on iPhone",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.6367.88 Mobile/15E148 Safari/604.1",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.6367.88",
      osName: "iOS",
      osVersion: "17.4",
    },
  },
  {
    label: "Firefox on iPhone",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/125.0 Mobile/15E148 Safari/605.1.15",
    expected: { browserName: "Firefox", browserVersion: "125.0", osName: "iOS", osVersion: "17.4" },
  },
  {
    label: "Edge on iPhone",
    ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/124.2478.71 Mobile/15E148 Safari/605.1.15",
    expected: {
      browserName: "Edge",
      browserVersion: "124.2478.71",
      osName: "iOS",
      osVersion: "17.4",
    },
  },
  {
    label: "Chrome on ChromeOS",
    ua: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    expected: {
      browserName: "Chrome",
      browserVersion: "124.0.0.0",
      osName: "ChromeOS",
      osVersion: "14541.0.0",
    },
  },
];

const NULLS: ParsedUserAgent = {
  browserName: null,
  browserVersion: null,
  osName: null,
  osVersion: null,
};

describe("parseUserAgent", () => {
  it.each(CASES)("parses $label", ({ ua, expected }) => {
    expect(parseUserAgent(ua)).toEqual(expected);
  });

  it.each(["", "curl/8.4.0", "Googlebot", "Mozilla/5.0", "   "])(
    "returns nulls for unknown string %j",
    (ua) => {
      expect(parseUserAgent(ua)).toEqual(NULLS);
    },
  );
});
