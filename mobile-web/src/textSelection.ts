/** Whether the page's selection reaches into `node`. While it does, the words
 * there are in the reader's hand: replacing them drops the selection, and
 * scrolling them moves what the phone's handles are being dragged over. */
export function selectionReaches(node: Node | null | undefined): boolean {
  const selection = window.getSelection?.();
  return !!node && !!selection?.rangeCount && !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(node);
}
