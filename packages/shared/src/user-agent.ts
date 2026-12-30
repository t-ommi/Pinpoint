/**
 * Small user agent parser used when User-Agent Client Hints are unavailable (Req 1.6).
 * Recognises Chrome, Edge, Firefox, Safari and Opera on Windows, macOS, Linux, Android,
 * iOS and ChromeOS. Any value it cannot determine is null (Req 1.7).
 *
 * Order of checks matters: many browsers include the tokens of the browsers they derive
 * from, so Edge and Opera are checked before Chrome, Chrome before Safari, iOS before
 * macOS, and ChromeOS and Android before Linux.
 */
export type ParsedUserAgent = {
  browserName: string | null;
  browserVersion: string | null;
  osName: string | null;
  osVersion: string | null;
};

type Rule = { name: string; pattern: RegExp };

// Each pattern captures the version in group 1 (when one is present).
const BROWSER_RULES: readonly Rule[] = [
  { name: "Edge", pattern: /\b(?:Edg|EdgA|EdgiOS|Edge)\/([\d.]+)/ },
  { name: "Opera", pattern: /\b(?:OPR|OPT)\/([\d.]+)/ },
  { name: "Firefox", pattern: /\b(?:Firefox|FxiOS)\/([\d.]+)/ },
  { name: "Chrome", pattern: /\b(?:Chrome|CriOS)\/([\d.]+)/ },
  { name: "Safari", pattern: /\bVersion\/([\d.]+).*\bSafari\// },
];

const WINDOWS_NT_VERSIONS: Record<string, string> = {
  "10.0": "10",
  "6.3": "8.1",
  "6.2": "8",
  "6.1": "7",
};

function underscoresToDots(value: string | undefined): string | null {
  return value ? value.replace(/_/g, ".") : null;
}

function parseBrowser(ua: string): Pick<ParsedUserAgent, "browserName" | "browserVersion"> {
  for (const rule of BROWSER_RULES) {
    const match = rule.pattern.exec(ua);
    if (match) return { browserName: rule.name, browserVersion: match[1] ?? null };
  }
  return { browserName: null, browserVersion: null };
}

function parseOs(ua: string): Pick<ParsedUserAgent, "osName" | "osVersion"> {
  if (/\b(?:iPhone|iPad|iPod)\b/.test(ua)) {
    const match = /\bOS (\d+(?:_\d+)*) like Mac OS X/.exec(ua);
    return { osName: "iOS", osVersion: underscoresToDots(match?.[1]) };
  }
  if (/\bWindows\b/.test(ua)) {
    const nt = /\bWindows NT (\d+\.\d+)/.exec(ua)?.[1];
    return { osName: "Windows", osVersion: nt ? (WINDOWS_NT_VERSIONS[nt] ?? nt) : null };
  }
  if (/\bMac OS X\b|\bMacintosh\b/.test(ua)) {
    const match = /\bMac OS X (\d+(?:[._]\d+)*)/.exec(ua);
    return { osName: "macOS", osVersion: underscoresToDots(match?.[1]) };
  }
  if (/\bCrOS\b/.test(ua)) {
    const match = /\bCrOS \S+ ([\d.]+)/.exec(ua);
    return { osName: "ChromeOS", osVersion: match?.[1] ?? null };
  }
  if (/\bAndroid\b/.test(ua)) {
    const match = /\bAndroid (\d+(?:\.\d+)*)/.exec(ua);
    return { osName: "Android", osVersion: match?.[1] ?? null };
  }
  if (/\bLinux\b/.test(ua)) {
    return { osName: "Linux", osVersion: null };
  }
  return { osName: null, osVersion: null };
}

export function parseUserAgent(ua: string): ParsedUserAgent {
  return { ...parseBrowser(ua), ...parseOs(ua) };
}
