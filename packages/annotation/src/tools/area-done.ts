// The Done flow of the Area_Tool and Arrow_Tool: runs the AreaBuilder on the MarkupDraft and
// opens the Composer beside the Markup (design "AreaBuilder", "Composer changes" and "Client
// error handling"; Req 3.1 to 3.6, 15.7, 18.3, 19.3, gap 4).
//
// Pass `onDone` as the ToolController `onDone` port. Every refusal shows its message through
// `notify` (the Notice inside the Pinpoint_UI_Root, which is announced) and keeps the draft and
// Review_Mode as they are. A broad Reference element shows its notice and still opens the
// Composer. While the Composer is open for the Markup, the PaintSurface is suspended so the
// region stays fixed (Req 3.3); cancelling hands the draft back (Req 3.4) and a successful
// submission clears it (Req 3.5).
//
// Done with the Group toggle on, in reattach mode or in a Markup_Edit belongs to other flows
// (tasks 9.1, 10.x, 9.3) and is ignored here.
import {
  build,
  type AreaBuilderEnv,
  type BuildFailureReason,
  type BuildResult,
} from "../area/area-builder";
import type { Composer } from "../composer";
import { SELECTION_ERROR_MESSAGE } from "../notice";
import type { DraftSnapshot, MarkupDraft } from "../paint/markup-draft";
import type { DoneContext, LayerPort } from "./tool-controller";
import { isPaintingTool } from "./tool-model";

/** Messages for each refusal, from the design's client error table. */
export const DONE_MESSAGES: Readonly<Record<BuildFailureReason, string>> = {
  empty: "Paint an area or draw an arrow first.",
  mixed_layers:
    "This markup crosses fixed and scrolling content. Use the Group_Tool to mark them separately.",
  too_complex: "This area is too detailed. Undo some strokes or use the Group_Tool.",
  anchor_failed: SELECTION_ERROR_MESSAGE,
};

/** Notice for a Broad_Anchor (Req 19.3); the Composer still opens. */
export const BROAD_AREA_NOTICE = "This area is large. For separate parts, try the Group_Tool.";

export type NoticeTone = "info" | "error";

export interface AreaDoneOptions {
  /** The one MarkupDraft the ToolController owns. */
  draft: MarkupDraft;
  composer: Pick<Composer, "openFor">;
  /** Shows a message inside the Pinpoint_UI_Root, such as `Notice.show`. */
  notify: (text: string, tone: NoticeTone) => void;
  /** The PaintSurface, suspended while the Composer is open for the Markup (Req 3.3). */
  surface?: { setSuspended(suspended: boolean): void };
  /** The PaintLayer, redrawn after a successful submission cleared the draft (Req 3.5). */
  layer?: Pick<LayerPort, "redraw">;
  /** Called after the draft was cleared, so the toolbar re-renders (`ToolController.markupChanged`). */
  onDraftChanged?: () => void;
  /** False once Review_Mode is off; a build finishing after that opens nothing. Default: true. */
  isActive?: () => boolean;
  /** The element that receives focus when the Composer closes. */
  returnFocus?: () => Element | null;
  /** Environment for the AreaBuilder (UiRoot exclusion, scheduler, injected boxes). */
  builder?: AreaBuilderEnv;
}

export interface AreaDoneFlow {
  /** True while a build is running. */
  readonly busy: boolean;
  /** The ToolController `onDone` port. Starts `run` for the Area_Tool and Arrow_Tool in select mode. */
  onDone(ctx: DoneContext): string | void;
  /**
   * Builds the Area and opens the Composer, or shows the refusal message. Resolves with the
   * build result, or null when nothing was built (busy, stale or no longer active).
   */
  run(): Promise<BuildResult | null>;
}

function sameSnapshot(a: DraftSnapshot, b: DraftSnapshot): boolean {
  const same = <T>(x: readonly T[], y: readonly T[]) =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return a.base === b.base && same(a.strokes, b.strokes) && same(a.arrows, b.arrows);
}

export function createAreaDoneFlow(options: AreaDoneOptions): AreaDoneFlow {
  const { draft, composer, notify, surface, layer } = options;
  const isActive = options.isActive ?? (() => true);
  let busy = false;

  async function run(): Promise<BuildResult | null> {
    if (busy) return null;
    busy = true;
    const before = draft.snapshot();
    // Fix the region while the shape is computed, so the result matches what was painted.
    surface?.setSuspended(true);
    let result: BuildResult;
    try {
      result = await build(before, options.builder);
    } catch {
      result = { ok: false, reason: "too_complex" };
    } finally {
      busy = false;
    }
    if (!isActive() || !sameSnapshot(before, draft.snapshot())) {
      surface?.setSuspended(false);
      return null;
    }
    if (!result.ok) {
      // Each refusal keeps the draft and Review_Mode (Req 3.2, 3.6, 18.3, gap 4).
      surface?.setSuspended(false);
      notify(DONE_MESSAGES[result.reason], result.reason === "empty" ? "info" : "error");
      return result;
    }
    if (result.broad) notify(BROAD_AREA_NOTICE, "info");
    composer.openFor({
      rect: result.rect,
      anchor: result.anchor,
      area: result.area,
      returnFocus: options.returnFocus?.() ?? null,
      onCancel: () => surface?.setSuspended(false),
      onCreated: () => {
        draft.reset();
        surface?.setSuspended(false);
        layer?.redraw();
        options.onDraftChanged?.();
      },
    });
    return result;
  }

  return {
    get busy() {
      return busy;
    },
    onDone(ctx) {
      if (ctx.group || ctx.mode.kind !== "select" || !isPaintingTool(ctx.tool)) return;
      void run();
    },
    run,
  };
}
