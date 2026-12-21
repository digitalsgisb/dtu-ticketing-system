import { useEffect, type RefObject } from "react";

const MAX_STRETCH = 90;
const RELEASE_AFTER_MS = 120;
const SPRING = "transform .5s cubic-bezier(.22, 1.35, .36, 1)";

/** Scrolls inside something other than the page itself (a drawer, a table, a list) keep their own feel. */
function scrollsOnItsOwn(target: EventTarget | null, deltaY: number) {
  for (let node = target instanceof Element ? target : null; node && node !== document.body; node = node.parentElement) {
    if (node.closest("[aria-modal='true'], .sm-drawer-backdrop")) return true;
    const overflow = getComputedStyle(node).overflowY;
    if (/(auto|scroll)/.test(overflow) && node.scrollHeight > node.clientHeight + 1) {
      const atTop = node.scrollTop <= 0, atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
      if ((deltaY < 0 && !atTop) || (deltaY > 0 && !atEnd)) return true;
    }
  }
  return false;
}

/**
 * A rubber-band stretch when the mouse wheel or trackpad pushes past the top or end of the page,
 * springing back once the push stops. Macs already do this natively, and reduced motion turns it off.
 */
export function useElasticScroll(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (/Mac|iPhone|iPad/.test(navigator.platform) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let offset = 0;
    let release: number | undefined;
    const apply = (value: number, animate: boolean) => {
      element.style.transition = animate ? SPRING : "none";
      element.style.transform = value ? `translate3d(0, ${value.toFixed(1)}px, 0)` : "";
    };
    const settle = () => {
      offset = 0;
      apply(0, true);
      element.addEventListener("transitionend", () => { if (!offset) element.style.transition = ""; }, { once: true });
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      // A full-screen presentation sits above the page; stretching the page underneath would pull it out of place.
      if (document.body.classList.contains("monthly-presenting")) return;
      const page = document.scrollingElement ?? document.documentElement;
      const atTop = page.scrollTop <= 0;
      const atEnd = page.scrollTop + window.innerHeight >= page.scrollHeight - 1;
      const pushing = (event.deltaY < 0 && atTop) || (event.deltaY > 0 && atEnd);
      if (!pushing || scrollsOnItsOwn(event.target, event.deltaY)) return;
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      const resistance = 1 - Math.min(1, Math.abs(offset) / MAX_STRETCH);
      offset = Math.max(-MAX_STRETCH, Math.min(MAX_STRETCH, offset - delta * 0.22 * resistance));
      apply(offset, false);
      window.clearTimeout(release);
      release = window.setTimeout(settle, RELEASE_AFTER_MS);
    };
    window.addEventListener("wheel", onWheel, { passive: true });
    return () => { window.removeEventListener("wheel", onWheel); window.clearTimeout(release); element.style.transform = ""; element.style.transition = ""; };
  }, [ref]);
}
