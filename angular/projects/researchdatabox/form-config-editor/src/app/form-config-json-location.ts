import { findNodeAtLocation, parseTree } from 'jsonc-parser';
import { decodePointerKey } from './form-config-draft';

export function selectJsonValue(field: HTMLElement, pointer: string): void {
  if (!(field instanceof HTMLTextAreaElement) || field.ownerDocument.activeElement !== field) return;
  let node = parseTree(field.value);
  for (const key of pointer ? pointer.slice(1).split('/').map(decodePointerKey) : []) {
    if (!node) break;
    node = findNodeAtLocation(node, [node.type === 'array' ? Number(key) : key]);
  }
  if (node) {
    field.setSelectionRange(node.offset, node.offset + node.length);
    const line = field.value.slice(0, node.offset).split('\n').length;
    scrollToLine(field, node.offset, line);
  }
}

export function selectJsonError(field: HTMLTextAreaElement, source: string, offset: number, line: number): void {
  if (field.ownerDocument.activeElement !== field) return;
  const caret = source.slice(0, offset).replace(/\r\n?/g, '\n').length;
  field.setSelectionRange(caret, caret);
  scrollToLine(field, caret, line);
}

function scrollToLine(field: HTMLTextAreaElement, caret: number, line: number): void {
  const style = getComputedStyle(field);
  const lineHeight = Number.parseFloat(style.lineHeight);
  field.scrollTop = Math.max(0, (line - 1) * lineHeight - field.clientHeight / 2 + lineHeight);
  if (field.scrollWidth <= field.clientWidth) return;
  const lineStart = field.value.lastIndexOf('\n', caret - 1) + 1;
  const measure = field.ownerDocument.createElement('span');
  Object.assign(measure.style, {
    position: 'absolute',
    visibility: 'hidden',
    whiteSpace: 'pre',
    font: style.font,
    tabSize: style.tabSize,
  });
  measure.textContent = field.value.slice(lineStart, caret);
  field.after(measure);
  const column = measure.getBoundingClientRect().width + Number.parseFloat(style.paddingLeft);
  measure.remove();
  field.scrollLeft = Math.max(0, column - field.clientWidth / 2);
}
