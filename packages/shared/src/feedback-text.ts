// Splits the Composer's single Feedback field into the title and body the API stores.
import { LIMITS } from "./api-schemas";

export const ELLIPSIS = "…";

export interface FeedbackText {
  readonly title: string;
  readonly body: string;
}

/** Length in Unicode code points, as Zod 4 counts string `.min` and `.max`. */
const length = (s: string): number => Array.from(s).length;

/**
 * Cuts `line` to at most `max` code points, ending in an ellipsis. Cuts at the last space when
 * one falls in the second half of the kept text, so words stay whole; otherwise cuts mid-word.
 */
function cut(line: string, max: number): string {
  const points = Array.from(line);
  const kept = points.slice(0, max - 1).join("");
  const wordEnds = /\s/.test(points[max - 1] ?? " ");
  const space = kept.search(/\s\S*$/);
  const end = !wordEnds && space > kept.length / 2 ? kept.slice(0, space) : kept;
  return `${end.trimEnd()}${ELLIPSIS}`;
}

/**
 * Title: the first non-empty line, trimmed. Body: the lines after it, trimmed, possibly empty.
 * A first line longer than the title limit is cut with an ellipsis, and the body then starts
 * with the full first line, so no text is lost. Whitespace-only text gives an empty title.
 */
export function splitFeedbackText(text: string): FeedbackText {
  const trimmed = text.replace(/\r\n?/g, "\n").trim();
  const newline = trimmed.indexOf("\n");
  const first = (newline === -1 ? trimmed : trimmed.slice(0, newline)).trim();
  const rest = newline === -1 ? "" : trimmed.slice(newline + 1).trim();
  const max = LIMITS.feedbackTitle.max;
  if (length(first) <= max) return { title: first, body: rest };
  return { title: cut(first, max), body: rest === "" ? first : `${first}\n${rest}` };
}

/**
 * Inverts `splitFeedbackText`: the title alone when the body is empty, otherwise the title, a
 * blank line and the body. When the title is the cut form of the body's first line, the body
 * already holds the full text, so it is returned alone.
 */
export function joinFeedbackText(title: string, body: string): string {
  if (body === "") return title;
  if (title.endsWith(ELLIPSIS)) {
    const newline = body.indexOf("\n");
    const first = (newline === -1 ? body : body.slice(0, newline)).trim();
    const max = LIMITS.feedbackTitle.max;
    if (length(first) > max && cut(first, max) === title) return body;
  }
  return `${title}\n\n${body}`;
}
