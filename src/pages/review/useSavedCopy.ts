import { useEffect, useRef, useState } from "react";
import { notify } from "../../groupEditing";

type Change<T> = { apply: (value: T) => T; undo: (value: T) => T; request: () => Promise<unknown>; failure: string; retry?: () => void; done?: () => void };

/** A copy of server data that changes at once; a refused save puts it back and says why. */
export function useSavedCopy<T>(saved: T, onReload: () => unknown) {
  const [value, setValue] = useState(saved);
  const pending = useRef(0);
  useEffect(() => { if (!pending.current) setValue(saved); }, [saved]);
  const save = async ({ apply, undo, request, failure, retry, done }: Change<T>) => {
    setValue(apply); pending.current++;
    let ok = false;
    try { await request(); ok = true; }
    catch (err) { setValue(undo); notify("error", `${failure}: ${(err as Error).message}`, retry ? { label: "Edit again", run: retry } : undefined); }
    finally { pending.current--; }
    // Reloading after the last save picks up real ids, and anything that arrived while saving.
    if (!pending.current) await onReload();
    if (ok) done?.();
  };
  return [value, save] as const;
}
