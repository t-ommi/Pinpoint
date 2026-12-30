// Pinpoint design tokens (Req 30.1, 30.5, 30.7). Plain data shared by the Pinpoint_App, which
// maps them to CSS variables for Tailwind and shadcn/ui, and the Annotation_Package and Widget,
// which put the same variables on their shadow roots. Colors are lowercase hex so the generated
// CSS matches hand-written stylesheets character for character.
import {
  CATEGORIES,
  PRIORITIES,
  STATUSES,
  type Category,
  type Priority,
  type Status,
} from "./enums";

export const tokens = {
  color: {
    surface: "#ffffff",
    surfaceMuted: "#f4f5f7",
    accent: "#1f4fd8",
    accentFg: "#ffffff",
    text: "#111827",
    textMuted: "#4b5563",
    /** Decorative borders on cards and dividers. */
    border: "#d1d5db",
    /** Borders that identify a control (inputs, outline buttons); at least 3:1 on surfaces. */
    controlBorder: "#6b7280",
    focus: "#1f4fd8",
    danger: "#b91c1c",
    dangerFg: "#ffffff",
    /** Dark toast and tooltip background. */
    inverse: "#111827",
    inverseFg: "#ffffff",
    /** Translucent fill inside the Highlighter outline. */
    highlightFill: "rgba(31, 79, 216, 0.08)",
    shadow: "rgba(17, 24, 39, 0.2)",
    /** Text drawn on Status, Category and Priority badge and Pin fills. */
    badgeFg: "#ffffff",
    status: {
      open: "#1f4fd8",
      inProgress: "#b45309",
      resolved: "#047857",
    },
    category: {
      bug: "#b91c1c",
      design: "#7e22ce",
      suggestion: "#0e7490",
      accessibility: "#4338ca",
      content: "#be185d",
      other: "#4b5563",
    },
    /** Priority badge fills (Req 6.7); distinct from each other, white text on each. */
    priority: {
      none: "#4b5563",
      low: "#0f766e",
      medium: "#a16207",
      high: "#c2410c",
      urgent: "#991b1b",
    },
  },
  border: { width: "1px" },
  /** Focus ring and Highlighter outline (Req 11.2, 29.4). */
  focusRing: { width: "2px", offset: "2px" },
  radius: { sm: "6px", md: "8px", full: "999px" },
  fontFamily: {
    sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  },
  /** The single typography scale: 6 sizes from 12 to 30 CSS pixels (Req 30.1). */
  fontSize: {
    xs: "12px",
    sm: "14px",
    base: "16px",
    lg: "18px",
    xl: "24px",
    "2xl": "30px",
  },
} as const;

export type Tokens = typeof tokens;
export type StatusTokenKey = keyof Tokens["color"]["status"];
export type CategoryTokenKey = keyof Tokens["color"]["category"];
export type PriorityTokenKey = keyof Tokens["color"]["priority"];

/** Token key for each Status value. */
export const STATUS_TOKEN_KEYS: Readonly<Record<Status, StatusTokenKey>> = {
  Open: "open",
  "In progress": "inProgress",
  Resolved: "resolved",
};

/** Token key for each Category value. */
export const CATEGORY_TOKEN_KEYS: Readonly<Record<Category, CategoryTokenKey>> = {
  Bug: "bug",
  Design: "design",
  Suggestion: "suggestion",
  Accessibility: "accessibility",
  Content: "content",
  Other: "other",
};

/** Token key for each Priority value. */
export const PRIORITY_TOKEN_KEYS: Readonly<Record<Priority, PriorityTokenKey>> = {
  None: "none",
  Low: "low",
  Medium: "medium",
  High: "high",
  Urgent: "urgent",
};

/** Prefix for every generated CSS custom property, so host page variables cannot collide. */
export const CSS_VARIABLE_PREFIX = "--pp";

function kebab(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** CSS custom property name for a token path, e.g. `["color", "surfaceMuted"]` gives `--pp-color-surface-muted`. */
export function cssVariableName(path: readonly string[]): string {
  return [CSS_VARIABLE_PREFIX, ...path.map(kebab)].join("-");
}

/** `var(...)` reference for a token path. */
export function cssVar(path: readonly string[]): string {
  return `var(${cssVariableName(path)})`;
}

/**
 * Every token as a CSS custom property, in token declaration order. Nested groups join their keys
 * with `-`, so `tokens.color.status.inProgress` becomes `--pp-color-status-in-progress`.
 */
export function tokensToCssVariables(source: object = tokens): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (node: object, path: string[]) => {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === "string") out[cssVariableName([...path, key])] = value;
      else if (typeof value === "object" && value !== null) walk(value, [...path, key]);
    }
  };
  walk(source, []);
  return out;
}

/** The variables as CSS declarations, one per line with the given indent. */
export function cssVariableDeclarations(indent = "  "): string {
  return Object.entries(tokensToCssVariables())
    .map(([name, value]) => `${indent}${name}: ${value};`)
    .join("\n");
}

export function statusColor(status: Status): string {
  return tokens.color.status[STATUS_TOKEN_KEYS[status]];
}

export function categoryColor(category: Category): string {
  return tokens.color.category[CATEGORY_TOKEN_KEYS[category]];
}

export function priorityColor(priority: Priority): string {
  return tokens.color.priority[PRIORITY_TOKEN_KEYS[priority]];
}

/** `var(...)` reference to a Status color. */
export function statusColorVar(status: Status): string {
  return cssVar(["color", "status", STATUS_TOKEN_KEYS[status]]);
}

/** `var(...)` reference to a Category color. */
export function categoryColorVar(category: Category): string {
  return cssVar(["color", "category", CATEGORY_TOKEN_KEYS[category]]);
}

/** Minimum WCAG 2.x contrast: 4.5:1 for text, 3:1 for control boundaries and focus indicators. */
export const MIN_CONTRAST = { text: 4.5, control: 3 } as const;

export interface ContrastPair {
  /** What the pair is used for, shown in test failures. */
  readonly name: string;
  readonly kind: keyof typeof MIN_CONTRAST;
  readonly foreground: string;
  readonly background: string;
}

const c = tokens.color;

/** Every text and control color pair the UIs draw, for the WCAG contrast test (Req 29.6). */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  { name: "text on surface", kind: "text", foreground: c.text, background: c.surface },
  { name: "text on muted surface", kind: "text", foreground: c.text, background: c.surfaceMuted },
  { name: "muted text on surface", kind: "text", foreground: c.textMuted, background: c.surface },
  {
    name: "muted text on muted surface",
    kind: "text",
    foreground: c.textMuted,
    background: c.surfaceMuted,
  },
  { name: "accent text on surface", kind: "text", foreground: c.accent, background: c.surface },
  { name: "primary button text", kind: "text", foreground: c.accentFg, background: c.accent },
  { name: "error text on surface", kind: "text", foreground: c.danger, background: c.surface },
  { name: "destructive button text", kind: "text", foreground: c.dangerFg, background: c.danger },
  { name: "inverse notice text", kind: "text", foreground: c.inverseFg, background: c.inverse },
  ...STATUSES.map((status): ContrastPair => ({
    name: `${status} badge text`,
    kind: "text",
    foreground: c.badgeFg,
    background: statusColor(status),
  })),
  ...CATEGORIES.map((category): ContrastPair => ({
    name: `${category} badge text`,
    kind: "text",
    foreground: c.badgeFg,
    background: categoryColor(category),
  })),
  ...PRIORITIES.map((priority): ContrastPair => ({
    name: `${priority} Priority badge text`,
    kind: "text",
    foreground: c.badgeFg,
    background: priorityColor(priority),
  })),
  {
    name: "control border on surface",
    kind: "control",
    foreground: c.controlBorder,
    background: c.surface,
  },
  {
    name: "control border on muted surface",
    kind: "control",
    foreground: c.controlBorder,
    background: c.surfaceMuted,
  },
  { name: "focus ring on surface", kind: "control", foreground: c.focus, background: c.surface },
  {
    name: "focus ring on muted surface",
    kind: "control",
    foreground: c.focus,
    background: c.surfaceMuted,
  },
  {
    name: "primary button on surface",
    kind: "control",
    foreground: c.accent,
    background: c.surface,
  },
  ...STATUSES.map((status): ContrastPair => ({
    name: `${status} Pin on surface`,
    kind: "control",
    foreground: statusColor(status),
    background: c.surface,
  })),
];

/** The Pinpoint logo: a cobalt map pin with a white inner circle, drawn for Pinpoint (Req 30.2). */
export const PINPOINT_LOGO = {
  viewBox: "0 0 32 32",
  shapes: [
    {
      tag: "path",
      attributes: {
        d: "M16 2C10.2 2 5.5 6.6 5.5 12.4c0 7.4 8.6 15.9 9.5 16.8a1.4 1.4 0 0 0 2 0c.9-.9 9.5-9.4 9.5-16.8C26.5 6.6 21.8 2 16 2z",
        fill: tokens.color.accent,
      },
    },
    {
      tag: "circle",
      attributes: { cx: "16", cy: "12.4", r: "4.4", fill: tokens.color.surface },
    },
  ],
} as const;

/** The logo as standalone SVG markup; `pinpoint-logo.svg` and `apps/web/app/icon.svg` hold exactly this. */
export function logoSvgMarkup(): string {
  const shapes = PINPOINT_LOGO.shapes.map((shape) => {
    const attrs = Object.entries(shape.attributes)
      .map(([name, value]) => `${name}="${value}"`)
      .join(" ");
    return `  <${shape.tag} ${attrs}/>`;
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${PINPOINT_LOGO.viewBox}">`,
    ...shapes,
    "</svg>",
    "",
  ].join("\n");
}
