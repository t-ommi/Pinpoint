// Safe text for user-supplied strings (Req 19.8, 31.6). Project names, User names, Feedback
// titles and bodies, Reply bodies, Anchor `textExcerpt` values and Invite emails go through
// <Text>, which passes the string to React as a single text child. React escapes text children,
// so `<img src=x onerror=alert(1)>` is shown as those characters and creates no element.
//
// `children` and `dangerouslySetInnerHTML` are not accepted; the text child always wins over a
// spread `children`, and React throws if `dangerouslySetInnerHTML` is forced in next to a child.
// The root ESLint config also bans
// `dangerouslySetInnerHTML` and HTML string sinks in apps/web. No hooks, so Server and Client
// Components can both use it.
import type { HTMLAttributes } from "react";

import { cn } from "@/lib/utils";

/** Elements <Text> may render as. All take phrasing content, so a text child is valid. */
export const TEXT_TAGS = [
  "span",
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "strong",
  "dt",
  "dd",
] as const;
export type TextTag = (typeof TEXT_TAGS)[number];

export type TextProps = Omit<
  HTMLAttributes<HTMLElement>,
  "children" | "dangerouslySetInnerHTML"
> & {
  /** The user string. `null` and `undefined` render `fallback`. */
  value: string | null | undefined;
  /** Element to render. Defaults to `span`. */
  as?: TextTag;
  /** Keeps spaces and line breaks and wraps long words, for bodies. */
  multiline?: boolean;
  /** Shown when `value` is `null` or `undefined`. Defaults to the empty string. */
  fallback?: string;
};

/** Class added by `multiline`: keeps whitespace and newlines, breaks long words. */
export const MULTILINE_CLASS = "whitespace-pre-wrap break-words";

/** The string <Text> renders: `value` when it is a string, otherwise `fallback`. */
export function toText(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function Text({
  value,
  as: Tag = "span",
  multiline = false,
  fallback = "",
  className,
  ...attrs
}: TextProps) {
  return (
    <Tag {...attrs} className={cn(multiline && MULTILINE_CLASS, className) || undefined}>
      {toText(value, fallback)}
    </Tag>
  );
}
