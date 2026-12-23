import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Photo = { src: string; name: string };
const photoOf = (link: HTMLAnchorElement): Photo => ({ src: link.getAttribute("href")!, name: link.dataset.photo || link.querySelector("img")?.alt || "Photo" });

/**
 * Shows pictures over the page instead of leaving it. Any link marked `data-photo` opens here when clicked; the other
 * marked links beside it can be stepped through. Mounted once for the whole app, before any page, so its keys win over a page's own.
 */
export function PhotoPopup() {
  const [open, setOpen] = useState<{ photos: Photo[]; at: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = useRef(open); shown.current = open;
  const popup = useRef<HTMLDivElement>(null), back = useRef<HTMLElement | null>(null);
  const step = (by: number) => { setFailed(false); setOpen(current => current && { ...current, at: (current.at + by + current.photos.length) % current.photos.length }); };
  const close = () => { setOpen(null); queueMicrotask(() => { if (back.current?.isConnected) back.current.focus({ preventScroll: true }); }); };
  useEffect(() => {
    const click = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[data-photo]");
      // A click meant for a new tab still gets one.
      if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      // Pictures side by side, or each in a frame of its own such as a figure.
      const near = link.parentElement!.querySelectorAll<HTMLAnchorElement>("a[data-photo]"), set = [...near.length > 1 ? near : link.parentElement!.parentElement!.querySelectorAll<HTMLAnchorElement>("a[data-photo]")];
      back.current = link; setFailed(false); setOpen({ photos: set.map(photoOf), at: set.indexOf(link) });
    };
    const key = (event: KeyboardEvent) => {
      if (!shown.current) return;
      event.stopImmediatePropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (shown.current.photos.length > 1 && (event.key === "ArrowRight" || event.key === "ArrowLeft")) { event.preventDefault(); step(event.key === "ArrowRight" ? 1 : -1); }
      if (event.key === "Tab") {
        const stops = [...popup.current!.querySelectorAll<HTMLElement>("button, a")], at = stops.indexOf(document.activeElement as HTMLElement);
        event.preventDefault(); stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      }
    };
    document.addEventListener("click", click);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("click", click); window.removeEventListener("keydown", key, true); };
  }, []);
  const isOpen = open !== null;
  useEffect(() => { if (isOpen) popup.current?.querySelector<HTMLElement>(".photo-popup-close")?.focus(); }, [isOpen]);
  if (!open) return null;
  const photo = open.photos[open.at], many = open.photos.length > 1;
  return createPortal(<div ref={popup} className="photo-popup" role="dialog" aria-modal="true" aria-label={photo.name} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <figure>
      {failed ? <p>This picture could not be loaded.</p> : <img key={photo.src} src={photo.src} alt={photo.name} onError={() => setFailed(true)} />}
      <figcaption><span>{photo.name}</span>{many && <span>{open.at + 1} of {open.photos.length}</span>}<a href={photo.src} download>Download</a></figcaption>
    </figure>
    {many && <><button type="button" className="photo-popup-step is-back" aria-label="Previous picture" onClick={() => step(-1)}>‹</button><button type="button" className="photo-popup-step is-next" aria-label="Next picture" onClick={() => step(1)}>›</button></>}
    <button type="button" className="photo-popup-close" aria-label="Close picture" onClick={close}>×</button>
  </div>, document.body);
}
