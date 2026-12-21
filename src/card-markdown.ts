import MarkdownIt, { type Token } from "markdown-it";

const markdown = new MarkdownIt({ html: false, breaks: true });

function tokenText(tokens: readonly Token[]): string {
  return tokens
    .map((token) => {
      if (token.children) return tokenText(token.children);
      if (token.type.endsWith("break") || (token.block && token.nesting === -1)) return " ";
      return token.content;
    })
    .join("");
}

export function markdownPreview(source: string) {
  // Most vocabulary is plain text; skip tokenizing it when building the search index.
  const text = /[\n\r\\`*_~#[\]<>|&!=]|\s{2}|^[-+:]|\d\./.test(source)
    ? tokenText(markdown.parse(source, {}))
    : source;
  return text.replace(/\s+/g, " ").trim() || source.trim();
}

const elements = new Set([
  "p",
  "em",
  "strong",
  "s",
  "a",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

export function renderCardMarkdown(target: HTMLElement, source: string) {
  const doc = target.ownerDocument;
  const fragment = doc.createDocumentFragment();
  function append(tokens: readonly Token[], parent: Node) {
    let node = parent;
    for (const token of tokens) {
      if (token.hidden) continue;
      if (token.children && token.type !== "image") {
        append(token.children, node);
      } else if (elements.has(token.tag) && token.nesting !== 0) {
        if (token.nesting === -1) {
          node = node.parentNode ?? parent;
          continue;
        }
        const href = token.attrGet("href");
        const safeLink = typeof href === "string" && /^(https?:\/\/|mailto:)/i.test(href);
        const tag = token.tag === "a" && !safeLink ? "span" : token.tag;
        const element = doc.createElement(tag);
        if (tag === "a" && safeLink) {
          element.setAttribute("href", href);
          element.setAttribute("target", "_blank");
          element.setAttribute("rel", "noopener noreferrer");
        }
        const start = token.attrGet("start");
        if (tag === "ol" && start !== null) element.setAttribute("start", String(start));
        node.appendChild(element);
        node = element;
      } else if (token.type === "fence" || token.type === "code_block") {
        const pre = doc.createElement("pre");
        const code = doc.createElement("code");
        code.textContent = token.content;
        pre.append(code);
        node.appendChild(pre);
      } else if (token.type === "code_inline" || token.tag === "br" || token.tag === "hr") {
        const element = doc.createElement(token.type === "code_inline" ? "code" : token.tag);
        element.textContent = token.content;
        node.appendChild(element);
      } else {
        // Images display their alternative text. Never create an element that loads media.
        node.appendChild(
          doc.createTextNode(token.children ? tokenText(token.children) : token.content),
        );
      }
    }
  }
  append(markdown.parse(source, {}), fragment);
  target.replaceChildren(fragment);
}
