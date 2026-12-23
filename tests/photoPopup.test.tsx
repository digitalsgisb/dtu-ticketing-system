// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PhotoPopup } from "../src/components/PhotoPopup";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
beforeEach(async () => {
  host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  await act(async () => root.render(<><PhotoPopup /><div><a href="/one" data-photo="One">1</a><a href="/two" data-photo="Two">2</a><a href="/file.pdf">PDF</a></div></>));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const click = async (selector: string, options: MouseEventInit = {}) => { const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...options }); await act(async () => { document.querySelector(selector)!.dispatchEvent(event); }); return event; };
const press = (key: string) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const shown = () => document.querySelector(".photo-popup img")?.getAttribute("src");

it("opens a picture over the page, steps through its neighbours and closes", async () => {
  expect((await click("a[href='/two']")).defaultPrevented).toBe(true);
  expect(shown()).toBe("/two"); expect(document.querySelector(".photo-popup")!.textContent).toContain("Two2 of 2");
  await press("ArrowRight"); expect(shown()).toBe("/one");
  await click(".photo-popup img"); expect(shown()).toBe("/one");
  await click(".photo-popup"); expect(shown()).toBeUndefined();
});

it("closes on Escape before the page under it hears the key", async () => {
  const page = vi.fn(); window.addEventListener("keydown", page, true);
  await click("a[href='/one']"); await press("Escape");
  expect(shown()).toBeUndefined(); expect(page).not.toHaveBeenCalled();
  await press("Escape"); expect(page).toHaveBeenCalledTimes(1);
  window.removeEventListener("keydown", page, true);
});

it("leaves other files and new-tab clicks alone", async () => {
  // jsdom can't follow links, so the page stops them after the popup has had its say.
  const stop = (event: Event) => event.preventDefault(); let before = true;
  const look = (event: Event) => { before = event.defaultPrevented; stop(event); }; window.addEventListener("click", look);
  await click("a[href='/file.pdf']"); expect(before).toBe(false);
  await click("a[href='/one']", { ctrlKey: true }); expect(before).toBe(false); expect(shown()).toBeUndefined();
  window.removeEventListener("click", look);
});
