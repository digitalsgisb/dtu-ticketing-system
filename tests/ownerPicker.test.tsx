// @vitest-environment jsdom
import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnerPicker, type Owner } from "../src/components/OwnerPicker";

const users = [{ id: 1, name: "Aina Rahman", active: 1 }, { id: 2, name: "Farid", active: 1 }];
let root: Root, host: HTMLDivElement, saved: Owner[] | null;
function Form() {
  const [owners, setOwners] = useState<Owner[]>([]);
  return <form onSubmit={event => { event.preventDefault(); saved = owners; }}><OwnerPicker users={users} value={owners} onChange={setOwners} /></form>;
}
beforeEach(async () => { vi.stubGlobal("React", React); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); saved = null; host = document.createElement("div"); document.body.append(host); root = createRoot(host); await act(async () => root.render(<Form />)); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const input = () => host.querySelector<HTMLInputElement>("input")!;
const type = (text: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); });
const enter = () => act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
const submit = () => act(async () => host.querySelector("form")!.requestSubmit());

it("adds typed names, and picks the account when the name has one", async () => {
  await type(" Cik  Adnan "); await enter(); await type("aina rahman"); await enter(); await type("cik adnan"); await enter();
  expect([...host.querySelectorAll(".owner-chip > span")].map(chip => chip.textContent)).toEqual(["Cik Adnan", "Aina Rahman"]);
  await submit(); expect(saved).toEqual(["Cik Adnan", 1]);
});

it("keeps a name that was typed but not added before saving", async () => {
  await type("Puan Siti"); await submit();
  expect(saved).toEqual(["Puan Siti"]);
});
