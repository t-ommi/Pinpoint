// Browser-side helpers shared by the Acceptance_Suite specs.
//
// - `openShadowRoots`: the Widget renders into closed shadow roots, which Playwright cannot
//   pierce. In tests only, an init script makes `attachShadow` create open roots; production code
//   is unchanged.
// - `storeReviewToken`: puts a Review_Token into `sessionStorage` under the Widget's key
//   (`pinpoint:token:<projectId>`, Req 8.6) before any page script runs, once per tab, so a test
//   that signs the Widget out is not signed back in by the next navigation.
// - `useDemoProject`: points the Demo_Site's Widget_Snippet at a Project the test created (see
//   fixtures.ts for why).
import type { BrowserContext } from "@playwright/test";
import { e2eUrls } from "../../playwright.config";

/** A Page or a BrowserContext: both take init scripts. */
type Target = Pick<BrowserContext, "addInitScript">;

export const tokenStorageKey = (projectId: string) => `pinpoint:token:${projectId}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function openShadowRoots(target: Target): Promise<void> {
  await target.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init: ShadowRootInit) {
      return attach.call(this, { ...init, mode: "open" });
    };
  });
}

export async function storeReviewToken(
  target: Target,
  projectId: string,
  token: string,
): Promise<void> {
  await target.addInitScript(
    ({ key, value, seeded }) => {
      try {
        if (window.sessionStorage.getItem(seeded) !== null) return;
        window.sessionStorage.setItem(key, value);
        window.sessionStorage.setItem(seeded, "1");
      } catch {
        // Opaque origins (about:blank) have no sessionStorage.
      }
    },
    {
      key: tokenStorageKey(projectId),
      value: token,
      seeded: `pinpoint:e2e:token-seeded:${projectId}`,
    },
  );
}

/**
 * Points the Demo_Site's Widget_Snippet at `projectId` on every Demo_Site page, frames included.
 * An init script watches the parser and sets the snippet's `data-project-id` as soon as the
 * `<script>` element is inserted, before the deferred `widget.js` runs and reads it. The served
 * page, `widget.js` and the API calls are unchanged. (Fulfilling the document from a route
 * instead would make Chromium treat the page as public and block its loopback requests in local
 * runs.)
 */
export async function useDemoProject(target: Target, projectId: string): Promise<void> {
  if (!UUID.test(projectId)) throw new Error("Project IDs are UUIDs.");
  await target.addInitScript(
    ({ demoOrigin, id }) => {
      if (window.location.origin !== demoOrigin) return;
      const retarget = (node: Node) => {
        if (node instanceof HTMLScriptElement && node.hasAttribute("data-project-id")) {
          node.setAttribute("data-project-id", id);
        }
      };
      new MutationObserver((records) => {
        for (const record of records) record.addedNodes.forEach(retarget);
      }).observe(document, { childList: true, subtree: true });
    },
    { demoOrigin: new URL(e2eUrls.demoUrl).origin, id: projectId },
  );
}

/** The Project ID in the Demo_Site's own Widget_Snippet, as deployed. */
export function demoSnippetProjectId(html: string): string {
  const match = /<script\b[^>]*\bdata-project-id="([^"]+)"/i.exec(html);
  if (!match?.[1]) throw new Error("The Demo_Site page has no Widget_Snippet; check its env.");
  return match[1];
}
