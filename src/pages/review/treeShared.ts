import type { WebGLRenderer } from "three";
import type { Tone } from "./model";

export type TreeBranch = { id: number; tier: number; lights: { id: number; tone: Tone }[] };
export type TreeOptions = {
  reduced: boolean;
  /** The badge drawn in HTML for a department; the scene moves it to its place on the tree. */
  badge: (id: number) => HTMLElement | null;
  /** Share of the stage the department screen covers on the right (0 to 1). */
  covered: () => number;
  onPick: (id: number) => void;
  onLight: (light: { id: number; x: number; y: number } | null) => void;
  /** The computer cannot draw the tree smoothly. */
  onSlow: () => void;
};
export type Tree = { setBranches: (branches: TreeBranch[]) => void; focus: (id: number | null) => void; hold: (held: boolean) => void; start: () => void; dispose: () => void };

export const ease = (t: number) => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const tierOf = (branch: TreeBranch) => Math.min(3, Math.max(1, branch.tier));

/** Watch the first seconds of drawing: use a lower resolution first, then give up on 3D. */
export function frameJudge(renderer: WebGLRenderer, onSlow: () => void) {
  let samples = 0, spent = 0, lowered = false, judged = false;
  return (elapsed: number) => {
    if (judged || elapsed > 250 || document.visibilityState !== "visible") return;
    samples++; spent += elapsed;
    if (samples < 70) return;
    const average = spent / samples; samples = 0; spent = 0;
    if (average < 45) judged = true;
    else if (!lowered) { lowered = true; renderer.setPixelRatio(1); }
    else { judged = true; onSlow(); }
  };
}
