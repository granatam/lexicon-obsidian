// Use the browser top layer so scroll containers can't clip a panel.
export function anchored(panel: HTMLElement) {
  const doc = panel.ownerDocument;
  const view = doc.defaultView;
  const disclosure = panel.closest("details");
  const anchor = disclosure?.querySelector("summary");
  const pane = anchor?.closest(".library, .lexicon-dialog .modal-content");
  if (!view || !disclosure || !anchor || !pane) throw new Error("Missing Lexicon popover anchor");
  const viewport = view.visualViewport;
  panel.popover = "manual";
  panel.showPopover();
  const position = () => {
    if (!disclosure.open) return;
    const box = pane.getBoundingClientRect();
    const trigger = anchor.getBoundingClientRect();
    const gap = 8;
    const style = view.getComputedStyle(panel);
    const safeInset = (edge: string) =>
      Number.parseFloat(style.getPropertyValue(`--safe-area-inset-${edge}`)) || 0;
    const { clientWidth, clientHeight } = doc.documentElement;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    const viewportTop = viewport?.offsetTop ?? 0;
    const left = Math.max(box.left, viewportLeft, safeInset("left")) + gap;
    const top = Math.max(box.top, viewportTop, safeInset("top")) + gap;
    const right =
      Math.min(
        box.right,
        viewportLeft + (viewport?.width ?? clientWidth),
        clientWidth - safeInset("right"),
      ) - gap;
    const bottom =
      Math.min(
        box.bottom,
        viewportTop + (viewport?.height ?? clientHeight),
        clientHeight - safeInset("bottom"),
      ) - gap;
    if (
      right <= left ||
      bottom <= top ||
      trigger.bottom <= top - gap ||
      trigger.top >= bottom + gap ||
      trigger.right <= left - gap ||
      trigger.left >= right + gap
    ) {
      disclosure.open = false;
      return;
    }

    panel.style.maxWidth = `${right - left}px`;
    const above = trigger.top - gap - top;
    const below = bottom - trigger.bottom - gap;
    const borderHeight = panel.offsetHeight - panel.clientHeight;
    const height = panel.scrollHeight + borderHeight;
    const up = below < height && above > below;
    const space = up ? above : below;
    // On very short viewports, allow overlap rather than clipping every row.
    const firstItem = panel.querySelector("button");
    const rowHeight =
      (firstItem?.offsetHeight ?? 0) +
      borderHeight +
      Number.parseFloat(style.paddingTop) +
      Number.parseFloat(style.paddingBottom);
    panel.style.maxHeight = `${space < Math.min(rowHeight, height) ? bottom - top : space}px`;
    const y = up ? trigger.top - gap - panel.offsetHeight : trigger.bottom + gap;
    const x = style.direction === "rtl" ? trigger.left : trigger.right - panel.offsetWidth;
    panel.style.left = `${Math.max(left, Math.min(right - panel.offsetWidth, x))}px`;
    panel.style.top = `${Math.max(top, Math.min(bottom - panel.offsetHeight, y))}px`;
  };
  const scroll = (event: Event) => {
    if (event.target !== panel) position();
  };
  function arrows(event: KeyboardEvent) {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const items = [...panel.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const current = items.findIndex((item) => item === doc.activeElement);
    items[(current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
  }
  position();
  const observer = new ResizeObserver(position);
  observer.observe(pane);
  observer.observe(anchor);
  observer.observe(panel);
  view.addEventListener("scroll", scroll, true);
  view.addEventListener("resize", position);
  viewport?.addEventListener("resize", position);
  viewport?.addEventListener("scroll", position);
  panel.addEventListener("keydown", arrows);
  const initial =
    panel.querySelector<HTMLButtonElement>("button[aria-pressed=true]") ??
    panel.querySelector<HTMLButtonElement>("button:enabled");
  if (initial && disclosure.open) {
    initial.focus({ preventScroll: true });
    panel.scrollTop = Math.max(0, initial.offsetTop + initial.offsetHeight - panel.clientHeight);
  }
  return () => {
    observer.disconnect();
    view.removeEventListener("scroll", scroll, true);
    view.removeEventListener("resize", position);
    viewport?.removeEventListener("resize", position);
    viewport?.removeEventListener("scroll", position);
    panel.removeEventListener("keydown", arrows);
  };
}
