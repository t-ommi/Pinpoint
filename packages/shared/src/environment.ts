import * as z from "zod";

/** Current Environment_Snapshot format version (Req 2.1). */
export const ENVIRONMENT_VERSION = 1;

const boundedString = (max: number) => z.string().min(1).max(max).nullable();
const pixelSize = z.number().int().min(1).max(100_000).nullable();
const scrollOffset = z.number().int().min(0).max(10_000_000).nullable();

/** Environment_Snapshot version 1: a strict object with the bounds of Req 2.2. */
export const EnvironmentSchema = z
  .object({
    version: z.literal(ENVIRONMENT_VERSION),
    browserName: boundedString(64),
    browserVersion: boundedString(64),
    osName: boundedString(64),
    osVersion: boundedString(64),
    userAgent: boundedString(512),
    viewportWidth: pixelSize,
    viewportHeight: pixelSize,
    screenWidth: pixelSize,
    screenHeight: pixelSize,
    devicePixelRatio: z.number().gt(0).max(16).nullable(),
    scrollX: scrollOffset,
    scrollY: scrollOffset,
    language: boundedString(35),
    timeZone: boundedString(64),
    colorScheme: z.enum(["light", "dark"]).nullable(),
    touchSupport: z.boolean().nullable(),
  })
  .strict();

export type EnvironmentSnapshot = z.infer<typeof EnvironmentSchema>;

/** A viewport size in CSS pixels, such as the Captured_Viewport taken from an Anchor. */
export type Viewport = { width: number; height: number };

/** The values of the current browser that `environmentMismatches` compares (Req 4.10). */
export type CurrentEnvironment = {
  browserName: string | null;
  browserVersion: string | null;
  osName: string | null;
  devicePixelRatio: number | null;
  colorScheme: "light" | "dark" | null;
};

export type MismatchField =
  "browserName" | "browserMajorVersion" | "osName" | "devicePixelRatio" | "colorScheme";

export type Mismatch = { field: MismatchField; captured: string; current: string };

export type EnvironmentRow = { label: string; value: string };

/** Text shown for a field whose value is null (Req 3.2). */
export const UNKNOWN_VALUE = "Unknown";

/** Text shown when a Feedback has no valid Environment_Snapshot (Req 3.3). */
export const ENVIRONMENT_NOT_CAPTURED = "Environment not captured";

/** Returns the snapshot when the schema accepts `value`, and null otherwise (Req 2.9). */
export function parseEnvironmentValue(value: unknown): EnvironmentSnapshot | null {
  const result = EnvironmentSchema.safeParse(value);
  return result.success ? result.data : null;
}

type DisplayedField = Exclude<keyof EnvironmentSnapshot, "version" | "userAgent">;

/** Displayed fields and their labels, in display order (Req 3.1). */
const DISPLAYED_FIELDS: readonly { field: DisplayedField; label: string }[] = [
  { field: "browserName", label: "Browser" },
  { field: "browserVersion", label: "Browser version" },
  { field: "osName", label: "Operating system" },
  { field: "osVersion", label: "Operating system version" },
  { field: "viewportWidth", label: "Viewport width" },
  { field: "viewportHeight", label: "Viewport height" },
  { field: "screenWidth", label: "Screen width" },
  { field: "screenHeight", label: "Screen height" },
  { field: "devicePixelRatio", label: "Device pixel ratio" },
  { field: "scrollX", label: "Scroll X" },
  { field: "scrollY", label: "Scroll Y" },
  { field: "language", label: "Language" },
  { field: "timeZone", label: "Time zone" },
  { field: "colorScheme", label: "Color scheme" },
  { field: "touchSupport", label: "Touch support" },
];

function displayValue(value: string | number | boolean | null): string {
  if (value === null) return UNKNOWN_VALUE;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

/** Ordered label/value rows for display; null values become "Unknown" (Req 3.1, 3.2). */
export function environmentRows(env: EnvironmentSnapshot): EnvironmentRow[] {
  return DISPLAYED_FIELDS.map(({ field, label }) => ({ label, value: displayValue(env[field]) }));
}

/**
 * Plain text for the copy control: every row, the full user agent and the Canonical_URL (Req 3.4).
 * Without a snapshot it states that none was captured and gives the Captured_Viewport (Req 3.3).
 */
export function environmentText(
  env: EnvironmentSnapshot | null,
  canonicalUrl: string,
  fallbackViewport: Viewport,
): string {
  const lines =
    env === null
      ? [
          ENVIRONMENT_NOT_CAPTURED,
          `Viewport: ${fallbackViewport.width} × ${fallbackViewport.height}`,
        ]
      : [
          ...environmentRows(env).map(({ label, value }) => `${label}: ${value}`),
          `User agent: ${displayValue(env.userAgent)}`,
        ];
  lines.push(`Page URL: ${canonicalUrl}`);
  return lines.join("\n");
}

/** The part of a version string before the first ".". */
function majorVersion(version: string | null): string | null {
  return version === null ? null : (version.split(".")[0] ?? version);
}

/** Rounds to 2 decimal places, as the Environment_Collector does for the captured value. */
function roundRatio(ratio: number | null): number | null {
  return ratio === null ? null : Math.round(ratio * 100) / 100;
}

/**
 * Compared fields whose captured and current values are both non-null and differ, with both
 * values (Req 4.10). Returns an empty list when none differ (Req 4.11).
 */
export function environmentMismatches(
  captured: EnvironmentSnapshot,
  current: CurrentEnvironment,
): Mismatch[] {
  const pairs: [MismatchField, string | number | null, string | number | null][] = [
    ["browserName", captured.browserName, current.browserName],
    [
      "browserMajorVersion",
      majorVersion(captured.browserVersion),
      majorVersion(current.browserVersion),
    ],
    ["osName", captured.osName, current.osName],
    ["devicePixelRatio", captured.devicePixelRatio, roundRatio(current.devicePixelRatio)],
    ["colorScheme", captured.colorScheme, current.colorScheme],
  ];
  const mismatches: Mismatch[] = [];
  for (const [field, a, b] of pairs) {
    if (a === null || b === null || a === b) continue;
    mismatches.push({ field, captured: String(a), current: String(b) });
  }
  return mismatches;
}
