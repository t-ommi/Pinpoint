// ConflictDialog (annotation-tools Req 20.9 to 20.12; design "MarkupEditFlow and ConflictDialog").
//
// Opened by the reattach flow and the MarkupEditFlow through `MarkupConflictPort.show` when a
// Markup `PATCH` returns 409 `markup_conflict` with the current Feedback. The callers keep the
// reviewer's draft and own the follow-up requests; this module only shows the choice:
//
// - A `role="alertdialog"` inside the Pinpoint_UI_Root says "Someone else changed this markup."
//   and offers "Use theirs" and "Keep mine" (Req 20.9, 20.10).
// - The stored Markup from `current` is drawn as a ghost beside the draft: one viewport `<svg>`
//   with a neutral dashed outline per located item, placed with `placeAreaOn` on the targets
//   that `resolve` finds for the stored Anchors and Content_Anchors (Req 20.9). Element items
//   draw their element's visible box. The ghost follows scroll and resize like the
//   AreaHighlightRenderer, and is removed with the dialog.
// - "Use theirs" calls `request.useTheirs()`; "Keep mine" calls `request.keepMine()`, which
//   resends with `current.markupVersion`. Both close the dialog first. A further conflict calls
//   `show` again with the newer `current` (Req 20.11). The dialog never calls `keepMine` on its
//   own, and a newer `show` replaces the older request without running it, so nothing is
//   retried without the reviewer (Req 20.11).
// - Focus moves to the dialog and Tab stays inside it. Escape keeps the dialog and focuses it,
//   both through `ConflictPort.focus` (step 1 of the ToolController Escape order) and through
//   the dialog's own keydown handler. Each `show` announces the conflict through `announce`, the
//   ToolSwitcher live region (Req 13.3, 20.12). Closing returns focus to where it was.
//
// Integration (task 9.5): pass the same object as `conflict` to the reattach flow, the
// MarkupEditFlow (`MarkupConflictPort`) and the ToolController (`ConflictPort`).
import {
  parseAnchorValue,
  parseAreaValue,
  parseGroupValue,
  type Anchor,
  type AreaV1,
  type FeedbackDTO,
} from "@pinpoint/shared";
import type { Rect } from "./anchor-generator";
import { domRectOf } from "./area/reference";
import { el } from "./dom";
import type { MarkupConflictPort, MarkupConflictRequest } from "./reattach";
import { arrowsPath, shapePath } from "./render/area-highlight";
import {
  placeAreaOn,
  resolveContentAnchors,
  visibleBoxOf,
  type PlaceAreaOnEnv,
} from "./render/markup-resolver";
import { createPositionLoop } from "./position-loop";
import {
  CONFLICT_ACTIONS_CLASS,
  CONFLICT_CLASS,
  CONFLICT_GHOST_ARROWS_CLASS,
  CONFLICT_GHOST_CLASS,
  CONFLICT_GHOST_HALO_CLASS,
  CONFLICT_GHOST_LAYER_CLASS,
  CONFLICT_GHOST_SHAPE_CLASS,
  CONFLICT_TEXT_CLASS,
  INTERACTIVE_CLASS,
} from "./styles";
import type { ConflictPort } from "./tools/tool-controller";
import type { UiRoot } from "./ui-root";

export const CONFLICT_TEXT = {
  heading: "Someone else changed this markup.",
  description:
    "Their markup is shown with a dashed gray outline. Use theirs discards your changes. Keep mine saves your changes over theirs.",
  useTheirs: "Use theirs",
  keepMine: "Keep mine",
  announcement: "Someone else changed this markup. Choose Use theirs or Keep mine.",
} as const;

const SVG_NS = "http://www.w3.org/2000/svg";

export interface ConflictDialogOptions {
  ui: UiRoot;
  /** Resolves a stored Anchor to its element, as the FeedbackStore does; null when unlocated. */
  resolve: (anchor: Anchor) => Element | null;
  /** Polite live region text, such as `ToolController.announce` (Req 13.3, 20.12). */
  announce?: (text: string) => void;
  /** Layout reads for the ghost. The defaults read the DOM; tests inject them. */
  env?: PlaceAreaOnEnv;
}

export interface ConflictDialog extends MarkupConflictPort, ConflictPort {
  /** The `role="alertdialog"` element. */
  readonly element: HTMLElement;
  /** The ghost `<svg>` layer. */
  readonly ghost: SVGSVGElement;
  /** The request shown, or null while the dialog is closed. */
  readonly request: MarkupConflictRequest | null;
  /** Re-measures the ghost in the next animation frame. */
  refresh(): void;
  /** Closes the dialog without a choice, for example when Review_Mode turns off. */
  hide(): void;
  /** Removes the dialog, the ghost and every listener. Idempotent. */
  destroy(): void;
}

/** One stored item of `current` with its resolved targets. */
interface GhostItem {
  readonly area: AreaV1 | null;
  readonly target: Element;
  readonly contentTargets: readonly (Element | null)[];
  readonly g: SVGGElement;
  readonly halo: SVGPathElement;
  readonly shape: SVGPathElement;
  readonly arrows: SVGPathElement;
}

/** The stored items of `feedback` (Primary_Item first); invalid parts drop only themselves. */
function storedItems(feedback: FeedbackDTO): { anchor: Anchor | null; area: AreaV1 | null }[] {
  const areaOf = (value: unknown): AreaV1 | null => {
    if (value === null || value === undefined) return null;
    const parsed = parseAreaValue(value);
    return parsed.ok ? parsed.value : null;
  };
  const anchor = parseAnchorValue(feedback.anchor);
  const items = [{ anchor: anchor.ok ? anchor.value : null, area: areaOf(feedback.area) }];
  if (feedback.group !== null && feedback.group !== undefined) {
    const group = parseGroupValue(feedback.group);
    if (group.ok) for (const item of group.value.items) items.push({ ...item });
  }
  return items;
}

function n(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function rectPath(r: Rect): string {
  const right = r.left + r.width;
  const bottom = r.top + r.height;
  return `M${n(r.left)} ${n(r.top)} L${n(right)} ${n(r.top)} L${n(right)} ${n(bottom)} L${n(r.left)} ${n(bottom)} Z`;
}

function setHiddenAttr(node: Element, hidden: boolean): void {
  if (hidden) node.setAttribute("hidden", "");
  else node.removeAttribute("hidden");
}

export function createConflictDialog(options: ConflictDialogOptions): ConflictDialog {
  const { ui, resolve } = options;
  const env = options.env ?? {};
  const doc = ui.doc;
  const rectOf = env.rectOf ?? domRectOf;
  const connected = env.isConnected ?? ((node: Element) => node.isConnected);

  // ---- Dialog -----------------------------------------------------------------------------
  const useTheirsButton = el(doc, "button", {
    text: CONFLICT_TEXT.useTheirs,
    attrs: { type: "button" },
  });
  const keepMineButton = el(doc, "button", {
    text: CONFLICT_TEXT.keepMine,
    attrs: { type: "button" },
  });
  const element = el(
    doc,
    "div",
    {
      className: `${CONFLICT_CLASS} ${INTERACTIVE_CLASS}`,
      attrs: {
        role: "alertdialog",
        "aria-modal": "true",
        "aria-labelledby": "pp-conflict-heading",
        "aria-describedby": "pp-conflict-text",
        tabindex: "-1",
      },
    },
    [
      el(doc, "h2", { text: CONFLICT_TEXT.heading, attrs: { id: "pp-conflict-heading" } }),
      el(doc, "p", {
        className: CONFLICT_TEXT_CLASS,
        text: CONFLICT_TEXT.description,
        attrs: { id: "pp-conflict-text" },
      }),
      el(doc, "div", { className: CONFLICT_ACTIONS_CLASS }, [useTheirsButton, keepMineButton]),
    ],
  );
  element.hidden = true;
  ui.shadow.appendChild(element);

  // ---- Ghost ------------------------------------------------------------------------------
  const ghost = doc.createElementNS(SVG_NS, "svg");
  ghost.setAttribute("class", CONFLICT_GHOST_LAYER_CLASS);
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("focusable", "false");
  setHiddenAttr(ghost, true);
  // Before the overlay, after any Area_Highlight layer: under the PaintLayer draft and the UI.
  ui.overlay.before(ghost);

  let request: MarkupConflictRequest | null = null;
  let items: GhostItem[] = [];
  let returnTo: Element | null = null;
  let destroyed = false;
  const loop = createPositionLoop(doc.defaultView, measure);

  function path(className: string): SVGPathElement {
    const node = doc.createElementNS(SVG_NS, "path");
    node.setAttribute("class", className);
    return node;
  }

  function clearGhost(): void {
    for (const item of items) {
      loop.unobserve(item.target);
      for (const t of item.contentTargets) if (t !== null) loop.unobserve(t);
      item.g.remove();
    }
    items = [];
    setHiddenAttr(ghost, true);
  }

  function buildGhost(feedback: FeedbackDTO): void {
    clearGhost();
    for (const stored of storedItems(feedback)) {
      const target = stored.anchor === null ? null : resolve(stored.anchor);
      if (target === null) continue;
      const contentTargets =
        stored.area === null ? [] : resolveContentAnchors(stored.area, resolve);
      const g = doc.createElementNS(SVG_NS, "g");
      g.setAttribute("class", CONFLICT_GHOST_CLASS);
      g.setAttribute("data-feedback-id", feedback.id);
      g.setAttribute("data-item", String(items.length));
      setHiddenAttr(g, true);
      const halo = path(CONFLICT_GHOST_HALO_CLASS);
      const shape = path(CONFLICT_GHOST_SHAPE_CLASS);
      shape.setAttribute("fill-rule", "evenodd");
      const arrows = path(CONFLICT_GHOST_ARROWS_CLASS);
      g.append(halo, shape, arrows);
      ghost.appendChild(g);
      items.push({ area: stored.area, target, contentTargets, g, halo, shape, arrows });
      loop.observe(target);
      for (const t of contentTargets) if (t !== null) loop.observe(t);
    }
    setHiddenAttr(ghost, false);
  }

  /** Places every ghost item from the current boxes. */
  function measure(): void {
    if (destroyed || request === null) return;
    for (const item of items) {
      if (!connected(item.target)) {
        setHiddenAttr(item.g, true);
        continue;
      }
      let d: string;
      let arrowsD = "";
      if (item.area === null) {
        // An element item: its visible box (Req 8.3).
        const box = visibleBoxOf(item.target, env);
        if (box === null) {
          setHiddenAttr(item.g, true);
          continue;
        }
        d = rectPath(box);
      } else {
        const p = placeAreaOn(item.area, item.target, item.contentTargets, { ...env, rectOf });
        if (p === null) {
          setHiddenAttr(item.g, true);
          continue;
        }
        d = shapePath(item.area.shape, p.toPx);
        arrowsD = arrowsPath(item.area.arrows, p.toPx);
      }
      item.halo.setAttribute("d", d);
      item.shape.setAttribute("d", d);
      item.arrows.setAttribute("d", arrowsD);
      setHiddenAttr(item.g, false);
    }
  }

  // ---- Focus ------------------------------------------------------------------------------
  function focusables(): HTMLElement[] {
    return [useTheirsButton, keepMineButton];
  }

  function focusDialog(): void {
    element.focus({ preventScroll: true });
  }

  function restoreFocus(): void {
    const node = returnTo as HTMLElement | null;
    returnTo = null;
    if (node === null || !node.isConnected || typeof node.focus !== "function") return;
    node.focus({ preventScroll: true });
  }

  function onKeydown(event: KeyboardEvent): void {
    if (request === null) return;
    if (event.key === "Escape") {
      // The dialog is modal: Escape keeps it and moves focus to it (design Escape order step 1).
      event.preventDefault();
      focusDialog();
      return;
    }
    if (event.key !== "Tab") return;
    const list = focusables();
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const active = ui.shadow.activeElement;
    const inside = list.includes(active as HTMLElement);
    if (event.shiftKey && (active === first || !inside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !inside)) {
      event.preventDefault();
      first.focus();
    }
  }

  // ---- Open and close ---------------------------------------------------------------------
  function close(): MarkupConflictRequest | null {
    const shown = request;
    if (shown === null) return null;
    request = null;
    element.hidden = true;
    clearGhost();
    restoreFocus();
    return shown;
  }

  function choose(choice: "keepMine" | "useTheirs"): void {
    if (destroyed) return;
    const shown = close();
    // Each click is one request at most; the callers ignore a repeated choice as well.
    if (shown === null) return;
    if (choice === "keepMine") shown.keepMine();
    else shown.useTheirs();
  }

  element.addEventListener("keydown", onKeydown);
  useTheirsButton.addEventListener("click", () => choose("useTheirs"));
  keepMineButton.addEventListener("click", () => choose("keepMine"));

  const dialog: ConflictDialog = {
    element,
    ghost,
    get request() {
      return request;
    },
    get isShown() {
      return !destroyed && request !== null;
    },
    show(next) {
      if (destroyed) return;
      if (request === null) {
        const active = ui.shadow.activeElement ?? doc.activeElement;
        returnTo = active === doc.body || active === ui.host ? null : active;
      }
      // A newer conflict replaces the older request without running it (Req 20.11).
      request = next;
      buildGhost(next.current);
      element.hidden = false;
      measure();
      focusDialog();
      options.announce?.(CONFLICT_TEXT.announcement);
    },
    focus() {
      if (destroyed || request === null) return;
      focusDialog();
    },
    refresh() {
      if (!destroyed && request !== null) loop.schedule();
    },
    hide() {
      if (!destroyed) close();
    },
    destroy() {
      if (destroyed) return;
      request = null;
      returnTo = null;
      clearGhost();
      destroyed = true;
      loop.destroy();
      element.remove();
      ghost.remove();
    },
  };
  return dialog;
}
