// Lint fixture for test/lint-safe-text.test.ts. Each line marked `// expect: <rule>` must be
// reported with that rule; no other line may be. The root config ignores test/fixtures, and the
// test lints this file with `ignore: false`. Never imported.
import { createElement } from "react";

const html = "<img src=x onerror=alert(1)>";
const node = document.createElement("div");

export function Unsafe() {
  return <div dangerouslySetInnerHTML={{ __html: html }} />; // expect: no-restricted-syntax
}

export const unsafeElement = createElement("div", {
  dangerouslySetInnerHTML: { __html: html }, // expect: no-restricted-syntax
});

export const unsafeProps = { ["dangerouslySetInnerHTML"]: { __html: html } }; // expect: no-restricted-syntax

export function sinks(): void {
  node.innerHTML = html; // expect: no-restricted-syntax
  node.outerHTML = html; // expect: no-restricted-syntax
  node.insertAdjacentHTML("beforeend", html); // expect: no-restricted-syntax
  node["innerHTML"] = html; // expect: no-restricted-syntax
  document.write(html); // expect: no-restricted-syntax
  document.writeln(html); // expect: no-restricted-syntax
  document["write"](html); // expect: no-restricted-syntax
}

// Allowed: text APIs and React text children.
export function Safe() {
  node.textContent = html;
  node.append(document.createTextNode(html));
  return <p>{html}</p>;
}
