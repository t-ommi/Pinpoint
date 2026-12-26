// DOM construction helper. User-supplied strings only ever reach the DOM through `textContent`
// or attribute values, never as markup, so `<img src=x onerror=alert(1)>` shows as literal
// characters and creates no element (Req 31.6).

export interface ElOptions {
  className?: string;
  /** Plain text content. Set through `textContent`, never parsed as HTML. */
  text?: string;
  /** Attribute values. Event handler attributes (`on*`) are rejected. */
  attrs?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  options: ElOptions = {},
  children: Node[] = [],
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (options.className !== undefined) node.className = options.className;
  if (options.attrs) {
    for (const [name, value] of Object.entries(options.attrs)) {
      if (/^on/i.test(name))
        throw new Error(`el(): event handler attribute "${name}" is not allowed`);
      node.setAttribute(name, value);
    }
  }
  if (options.text !== undefined) node.textContent = options.text;
  for (const child of children) node.appendChild(child);
  return node;
}
