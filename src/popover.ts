// Use the browser top layer so scroll containers can't clip a panel.
export function anchored(panel: HTMLElement) {
  const doc = panel.ownerDocument;
  const view = doc.defaultView!;
  const anchor = panel.parentElement!.querySelector<HTMLElement>(
    "summary, [data-browse][aria-expanded=true]",
  )!;
  const pane = anchor.closest(".library")!;
  panel.popover = "manual";
  panel.showPopover();
  function position() {
    const box = pane.getBoundingClientRect();
    const trigger = anchor.getBoundingClientRect();
    const above = trigger.top - box.top - 16;
    const below = box.bottom - trigger.bottom - 16;
    const up = below < panel.scrollHeight && above > below;
    panel.style.maxWidth = `${box.width - 16}px`;
    panel.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
    panel.style.left = `${Math.max(box.left + 8, Math.min(box.right - 8, trigger.right) - panel.offsetWidth)}px`;
    panel.style.top = `${up ? trigger.top - 8 - panel.offsetHeight : trigger.bottom + 8}px`;
  }
  function arrows(event: KeyboardEvent) {
    if (event.target instanceof HTMLSelectElement || !["ArrowDown", "ArrowUp"].includes(event.key))
      return;
    event.preventDefault();
    const items = [
      ...panel.querySelectorAll<HTMLElement>("button:enabled,input:enabled,select:enabled"),
    ];
    const current = items.indexOf(doc.activeElement as HTMLElement);
    items[(current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
  }
  position();
  const observer = new ResizeObserver(position);
  observer.observe(pane);
  observer.observe(anchor);
  pane.addEventListener("scroll", position);
  view.addEventListener("resize", position);
  panel.addEventListener("keydown", arrows);
  const initial =
    panel.querySelector<HTMLElement>("[aria-pressed=true], input") ?? panel.querySelector("button");
  initial?.focus({ preventScroll: true });
  return () => {
    observer.disconnect();
    pane.removeEventListener("scroll", position);
    view.removeEventListener("resize", position);
    panel.removeEventListener("keydown", arrows);
  };
}
