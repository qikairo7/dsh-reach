import { parse, type DefaultTreeAdapterTypes } from 'parse5';

export type HtmlElement = DefaultTreeAdapterTypes.Element;
export type HtmlPage = DefaultTreeAdapterTypes.Document;
type Node = DefaultTreeAdapterTypes.Node;

export function documentOf(html: string) {
  return parse(html);
}

export function attribute(element: HtmlElement, name: string) {
  return element.attrs.find((attr) => attr.name === name)?.value;
}

function* walk(root: Node): Generator<Node> {
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    yield node;
    if ('tagName' in node && ['script', 'style', 'template', 'noscript'].includes(node.tagName)) continue;
    if ('childNodes' in node) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) {
        const child = node.childNodes[index];
        if (child) stack.push(child);
      }
    }
  }
}

export function elements(root: Node, tag?: string) {
  const result: HtmlElement[] = [];
  for (const node of walk(root)) {
    if ('tagName' in node && (!tag || node.tagName === tag)) result.push(node);
  }
  return result;
}

export function content(root: HtmlElement) {
  let result = '';
  for (const node of walk(root)) {
    if ('value' in node) result += node.value;
    if ('tagName' in node && node.tagName === 'br') result += '\n';
  }
  return result.replaceAll('\u00a0', ' ');
}

export function* jsonScripts(root: HtmlPage, attr: string, value?: string) {
  for (const script of elements(root, 'script')) {
    const marker = attribute(script, attr);
    if (attribute(script, 'type') !== 'application/json' || marker === undefined || (value !== undefined && marker !== value)) continue;
    yield script.childNodes.map((node) => ('value' in node ? node.value : '')).join('');
  }
}
