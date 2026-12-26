// @ts-nocheck
// Lint fixture for test/lint-boundaries.test.ts. Every line ending in `// expect: <rule>` must be
// reported by that rule at that line. Lines without a marker must not be reported by any
// boundary rule. This file is excluded from the normal lint run and is never executed.
import { something } from "../../../apps/web/src/lib/utils"; // expect: no-restricted-imports
import { other } from "@pinpoint/widget"; // expect: no-restricted-imports
import { normalizePageUrl } from "@pinpoint/shared";

export async function forbidden(doc: Document, el: HTMLElement): Promise<unknown[]> {
  return [
    something,
    other,
    normalizePageUrl,
    await import("../../../apps/demo/src/main"), // expect: no-restricted-syntax
    fetch("/x"), // expect: no-restricted-globals
    new XMLHttpRequest(), // expect: no-restricted-globals
    new WebSocket("wss://x"), // expect: no-restricted-globals
    new EventSource("/x"), // expect: no-restricted-globals
    localStorage.getItem("k"), // expect: no-restricted-globals
    sessionStorage.getItem("k"), // expect: no-restricted-globals
    indexedDB.open("db"), // expect: no-restricted-globals
    chrome.runtime.id, // expect: no-restricted-globals
    browser.runtime.id, // expect: no-restricted-globals
    globalThis.fetch("/x"), // expect: no-restricted-properties
    self.localStorage, // expect: no-restricted-properties
    navigator.sendBeacon("/x"), // expect: no-restricted-properties
    document.cookie, // expect: no-restricted-properties
    doc.cookie, // expect: no-restricted-properties
    window.fetch("/x"), // expect: no-restricted-syntax
    window.open("/x"), // expect: no-restricted-syntax
    window.postMessage("x", "*"), // expect: no-restricted-syntax
    window.pinpointConfig, // expect: no-restricted-syntax
    window["localStorage"], // expect: no-restricted-syntax
    (el.innerHTML = "<b>x</b>"), // expect: no-restricted-syntax
    el.outerHTML, // expect: no-restricted-syntax
    el.insertAdjacentHTML("beforeend", "<b>x</b>"), // expect: no-restricted-syntax
    el["innerHTML"], // expect: no-restricted-syntax
    // Allowed: standard window members and DOM APIs.
    window.document.title,
    window.location.href,
    window.innerWidth,
    window.getComputedStyle(el),
    window.requestAnimationFrame(() => undefined),
    (el.textContent = "<b>x</b>"),
  ];
}
