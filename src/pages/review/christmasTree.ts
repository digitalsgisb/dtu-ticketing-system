import * as THREE from "three";
import type { Tone } from "./model";
import { ease, frameJudge, mix, tierOf, type Tree, type TreeBranch, type TreeOptions } from "./treeShared";


/** Same statuses as the bars, brightened for the dark stage. */
export const lightColour: Record<Tone, string> = { done: "#1fa866", monitoring: "#8df2bf", prototype: "#c3a4ff", active: "#6aa8ff", hold: "#f3b550", planned: "#c3d2d8", muted: "#8fa5ad" };

const tiers: Record<number, { y: number; length: number; width: number; turn: number; focus: number }> = {
  1: { y: 4.6, length: 11.4, width: 3, turn: .35, focus: 28 },
  2: { y: 9.6, length: 6.9, width: 1.9, turn: 1.05, focus: 19 },
  3: { y: 14, length: 4.6, width: 1.35, turn: .1, focus: 16 }
};
const treeHeight = 20.5;
/** Repeatable randomness, so the tree has the same shape every time. */
const random = (seed: number) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

type Bough = { id: number | null; group: THREE.Group; angle: number; y: number; length: number; focusDistance: number; delay: number; dim: number;
  materials: THREE.MeshStandardMaterial[]; lights: { id: number; tone: Tone; core: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>; halo: THREE.Sprite; phase: number }[]; tip: THREE.Vector3 };
type View = { turn: number; tilt: number; distance: number; x: number; y: number; z: number; shift: number };

export function createChristmasTree(container: HTMLElement, options: TreeOptions): Tree {
  // Throws where WebGL is missing; the caller then shows the tiles.
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.domElement.setAttribute("aria-hidden", "true");
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#125a63", 36, 74);
  const camera = new THREE.PerspectiveCamera(32, 1, .1, 200);
  scene.add(new THREE.HemisphereLight("#d5fffa", "#0a3a46", 2.1));
  const key = new THREE.DirectionalLight("#ffffff", 2.4); key.position.set(-10, 24, 18); scene.add(key);
  const rim = new THREE.DirectionalLight("#6ff2e3", 2.2); rim.position.set(12, 8, -20); scene.add(rim);

  const tree = new THREE.Group(); scene.add(tree);
  const leafShape = new THREE.ConeGeometry(.17, 1.05, 4); leafShape.scale(1, 1, .42); leafShape.translate(0, .5, 0);
  const coreShape = new THREE.SphereGeometry(1, 14, 10);
  const glow = (() => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,255,255,.85)"); gradient.addColorStop(.25, "rgba(255,255,255,.32)"); gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient; context.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(canvas);
  })();

  // Trunk, and growth rings on the ground around it.
  const wood = new THREE.MeshStandardMaterial({ color: "#2f7f80", roughness: .75 });
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(.1, .62, treeHeight, 14, 1), wood);
  trunk.geometry.translate(0, treeHeight / 2, 0); tree.add(trunk);
  const flare = new THREE.Mesh(new THREE.CylinderGeometry(.56, 1.35, 1.5, 14, 1, true), wood); flare.position.y = .72; tree.add(flare);
  const rings: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  [2.3, 3.9, 5.2, 7.1, 8.4, 10.6].forEach((radius, index) => {
    const ring = new THREE.Mesh(new THREE.RingGeometry(radius, radius + (index % 3 === 1 ? .1 : .045), 96), new THREE.MeshBasicMaterial({ color: "#5fdccf", transparent: true, opacity: .34 - index * .045, side: THREE.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(index * .05, 0, index * .04); tree.add(ring); rings.push(ring);
  });

  const deep = new THREE.Color("#13757a"), bright = new THREE.Color("#2cb8b2"), tipColour = new THREE.Color("#8ff0e4"), shade = new THREE.Color("#125f67");
  function makeBough(seed: number, spec: { id: number | null; angle: number; y: number; length: number; width: number; leaves: number; focus: number; lights: TreeBranch["lights"]; delay: number }): Bough {
    const next = random(seed * 7919 + 13);
    const { length, width } = spec;
    const group = new THREE.Group(); group.position.y = spec.y; group.rotation.y = -spec.angle;
    // Cedar boughs sweep down from the trunk, then lift at the tip.
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(0, .1 * length, 0), new THREE.Vector3(.33 * length, .06 * length, 0), new THREE.Vector3(.7 * length, -.03 * length, 0), new THREE.Vector3(length, .05 * length, 0)]);
    const department = spec.id !== null, bare = department && !spec.leaves;
    const bark = new THREE.MeshStandardMaterial({ color: bare ? "#7d969c" : "#2f7f80", roughness: .8 });
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 16, department ? .024 * length ** .75 : .035, 6), bark));
    const materials = [bark];
    if (spec.leaves) {
      const material = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: .62, flatShading: true });
      const leaves = new THREE.InstancedMesh(leafShape, material, spec.leaves);
      const at = new THREE.Vector3(), direction = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), turn = new THREE.Quaternion(), size = new THREE.Vector3(), matrix = new THREE.Matrix4(), colour = new THREE.Color();
      for (let index = 0; index < spec.leaves; index++) {
        const t = .1 + .9 * next() ** .85, side = (next() + next() - 1) * width * Math.sin(Math.PI * (.12 + t * .8));
        curve.getPoint(t, at); at.z += side; at.y += (next() - .5) * .3 - Math.abs(side) * .2;
        direction.set(.9, -.12 - next() * .3, Math.sign(side) * (.35 + next() * .7)).normalize();
        turn.setFromUnitVectors(up, direction);
        const scale = (department ? .75 : .8) + next() * .6;
        leaves.setMatrixAt(index, matrix.compose(at, turn, size.set(scale, scale, scale)));
        if (department) { colour.copy(deep).lerp(bright, .25 + next() * .75); if (t > .8) colour.lerp(tipColour, (t - .8) * 2.4 * next()); }
        else colour.copy(shade).lerp(deep, next());
        leaves.setColorAt(index, colour);
      }
      group.add(leaves); materials.push(material);
    }
    const lights = spec.lights.map((light, index) => {
      const count = spec.lights.length, t = count === 1 ? .66 : .3 + .64 * index / (count - 1);
      const at = curve.getPoint(t); const spread = width * .62 * Math.sin(Math.PI * (.12 + t * .8));
      at.z += count === 1 ? 0 : (index % 2 ? 1 : -1) * spread * (.45 + .55 * next()); at.y += .42 + next() * .25;
      const colour = lightColour[light.tone];
      const core = new THREE.Mesh(coreShape, new THREE.MeshBasicMaterial({ color: colour, transparent: true, fog: false }));
      core.scale.setScalar(.1 + .009 * length); core.position.copy(at); core.userData = { light: light.id, department: spec.id };
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: colour, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      halo.scale.setScalar(.85 + .055 * length); halo.position.copy(at);
      group.add(core, halo);
      return { ...light, core, halo, phase: next() * 6.28 };
    });
    tree.add(group);
    return { id: spec.id, group, angle: spec.angle, y: spec.y, length, focusDistance: spec.focus, delay: spec.delay, dim: 1, materials, lights, tip: new THREE.Vector3(length * 1.04, .05 * length + .75, 0) };
  }
  const releaseBough = (bough: Bough) => {
    tree.remove(bough.group);
    bough.group.traverse(object => { if (object instanceof THREE.Mesh && object.geometry !== leafShape && object.geometry !== coreShape) object.geometry.dispose(); if (object instanceof THREE.InstancedMesh) object.dispose(); });
    bough.materials.forEach(material => material.dispose());
    bough.lights.forEach(light => { light.core.material.dispose(); light.halo.material.dispose(); });
  };

  // Quiet boughs that fill out the cedar's cone behind the departments.
  const filler: Bough[] = Array.from({ length: 46 }, (_, index) => {
    const up = index / 45, y = mix(2.7, 19.3, up);
    return makeBough(index + 100, { id: null, angle: index * 2.39996, y, length: mix(6.4, .75, up ** .85), width: mix(1.5, .35, up), leaves: Math.round(mix(105, 26, up)), focus: 0, lights: [], delay: up * .55 });
  });
  let boughs: Bough[] = [];

  let started = performance.now(), grown = options.reduced;
  const overview = (): View => ({ turn: 0, tilt: .13, distance: Math.max(43, 36 / Math.max(.4, camera.aspect)), x: 0, y: 9.6, z: 0, shift: 0 });
  let view = overview(), from = view, to = view, moved = 1;
  let focused: number | null = null, spin = options.reduced ? 0 : 1, velocity = 0;
  let dragging: { x: number; y: number; travel: number } | null = null, badgeHeld = false, pointer: { x: number; y: number } | null = null;

  const viewFor = (id: number | null): View => {
    const bough = boughs.find(item => item.id === id);
    if (!bough) return { ...overview(), turn: view.turn };
    // Show the bough reaching towards the viewer on the left, leaving the right for the department screen.
    const facing = Math.PI * .73, wanted = bough.angle - facing;
    const turn = view.turn + Math.atan2(Math.sin(wanted - view.turn), Math.cos(wanted - view.turn));
    return { turn, tilt: .2, distance: bough.focusDistance / Math.min(1, Math.max(.55, camera.aspect / 1.5)), x: Math.cos(facing) * bough.length * .5, y: bough.y + .3, z: Math.sin(facing) * bough.length * .4, shift: options.covered() / 2 };
  };
  const travel = (id: number | null) => { focused = id; velocity = 0; from = { ...view }; to = viewFor(id); moved = options.reduced ? 1 : 0; if (options.reduced) view = { ...to }; draw(); };

  const world = new THREE.Vector3(), raycaster = new THREE.Raycaster(), screen = new THREE.Vector2();
  let width = 1, height = 1, frame = 0, last = performance.now(), litBefore: number | null = null;
  const shadeBough = (bough: Bough, delta: number, now: number) => {
    const target = focused === null || focused === bough.id ? 1 : bough.id === null ? .34 : .2;
    bough.dim = options.reduced ? target : bough.dim + (target - bough.dim) * Math.min(1, delta * 5);
    bough.materials.forEach((material, index) => material.color.set(index ? "#ffffff" : bough.id !== null && bough.materials.length === 1 ? "#7d969c" : "#2f7f80").multiplyScalar(bough.dim));
    bough.lights.forEach(light => {
      // Work in progress breathes; everything else holds still.
      const pulse = light.tone === "active" && !options.reduced ? .72 + .28 * Math.sin(now / 620 + light.phase) : .82;
      light.core.material.opacity = bough.dim; light.halo.material.opacity = pulse * bough.dim;
    });
  };
  function place() {
    const cosine = Math.cos(view.tilt);
    camera.position.set(view.x, view.y + Math.sin(view.tilt) * view.distance, view.z + cosine * view.distance);
    camera.lookAt(view.x, view.y, view.z);
    camera.setViewOffset(width, height, view.shift * width, 0, width, height);
    tree.rotation.y = view.turn;
  }
  function draw(delta = 0, now = performance.now()) {
    place();
    const age = (now - started) / 1000;
    const grow = (delay: number) => grown ? 1 : ease(Math.min(1, Math.max(0, (age - delay) / 1.1)));
    trunk.scale.set(1, Math.max(.001, grow(0)), 1);
    rings.forEach((ring, index) => ring.scale.setScalar(Math.max(.001, grow(index * .08))));
    [...filler, ...boughs].forEach(bough => { bough.group.scale.setScalar(Math.max(.001, grow(.35 + bough.delay * 1.4))); shadeBough(bough, delta, now); });
    if (!grown && age > 2.7) grown = true;
    scene.updateMatrixWorld();
    boughs.forEach(bough => {
      const badge = options.badge(bough.id!);
      if (!badge) return;
      world.copy(bough.tip); bough.group.localToWorld(world);
      const front = Math.max(0, Math.min(1, (world.z / bough.length + 1) / 2));
      world.project(camera);
      const chosen = focused === bough.id, shown = grow(.75 + bough.delay * 1.4);
      const opacity = shown * (focused === null ? .38 + .62 * front : chosen ? 1 : 0);
      badge.style.transform = `translate(${((world.x + 1) * width / 2).toFixed(1)}px, ${((1 - world.y) * height / 2).toFixed(1)}px) translate(-50%, -50%) scale(${(chosen ? 1.08 : .72 + .28 * front).toFixed(3)})`;
      badge.style.opacity = opacity.toFixed(3);
      badge.style.zIndex = String(chosen ? 200 : Math.round(front * 100));
      badge.style.visibility = opacity < .02 ? "hidden" : "visible";
    });
    renderer.render(scene, camera);
  }
  function hoverLight() {
    let found: number | null = null;
    if (pointer && !dragging) {
      screen.set(pointer.x / width * 2 - 1, 1 - pointer.y / height * 2); raycaster.setFromCamera(screen, camera);
      const hit = raycaster.intersectObjects(boughs.filter(bough => focused === null || bough.id === focused).flatMap(bough => bough.lights.map(light => light.core)))[0];
      if (hit) found = hit.object.userData.light as number;
    }
    if (found !== null) options.onLight({ id: found, ...pointer! }); else if (litBefore !== null) options.onLight(null);
    litBefore = found; renderer.domElement.style.cursor = found !== null ? "pointer" : dragging ? "grabbing" : "grab";
  }

  const judge = options.reduced ? () => undefined : frameJudge(renderer, options.onSlow);
  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const elapsed = now - last, delta = Math.min(.05, elapsed / 1000); last = now; if (grown) judge(elapsed);
    if (moved < 1) { moved = Math.min(1, moved + delta / 1.15); const t = ease(moved); (Object.keys(view) as (keyof View)[]).forEach(name => { view[name] = mix(from[name], to[name], t); }); }
    else if (focused === null && !dragging) {
      const wanted = badgeHeld || litBefore !== null ? 0 : 1; spin += (wanted - spin) * Math.min(1, delta * 4);
      view.turn += velocity * delta + spin * .075 * delta; velocity *= Math.exp(-delta * 3);
    }
    draw(delta, now);
    if (pointer || litBefore !== null) hoverLight();
  }

  const local = (event: PointerEvent) => { const box = container.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
  const canvas = renderer.domElement;
  const down = (event: PointerEvent) => { dragging = { x: event.clientX, y: event.clientY, travel: 0 }; velocity = 0; canvas.setPointerCapture(event.pointerId); };
  const move = (event: PointerEvent) => {
    pointer = local(event);
    if (dragging) {
      const dx = event.clientX - dragging.x, dy = event.clientY - dragging.y;
      dragging = { x: event.clientX, y: event.clientY, travel: dragging.travel + Math.abs(dx) + Math.abs(dy) };
      if (moved === 1) { view.turn += dx * .0065; view.tilt = Math.max(-.02, Math.min(.55, view.tilt + dy * .003)); velocity = options.reduced ? 0 : dx * .22; }
    }
    if (options.reduced) { draw(); hoverLight(); }
  };
  const up = () => {
    const click = dragging && dragging.travel < 6; dragging = null; hoverLight();
    if (click && litBefore !== null) { const owner = boughs.find(bough => (focused === null || bough.id === focused) && bough.lights.some(light => light.id === litBefore)); if (owner?.id && owner.id !== focused) options.onPick(owner.id); }
  };
  const leave = () => { pointer = null; if (!dragging && litBefore !== null) { litBefore = null; options.onLight(null); } };
  canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", move); canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up); canvas.addEventListener("pointerleave", leave);

  const resize = () => {
    width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix();
    const target = viewFor(focused);
    if (moved < 1) to = target; else view = { ...target, turn: view.turn, tilt: view.tilt };
    draw();
  };
  const observer = new ResizeObserver(resize); observer.observe(container);
  const lost = (event: Event) => { event.preventDefault(); options.onSlow(); };
  canvas.addEventListener("webglcontextlost", lost);

  return {
    setBranches(branches: TreeBranch[]) {
      boughs.forEach(releaseBough);
      boughs = branches.map((branch, index) => {
        const tier = tiers[tierOf(branch)], peers = branches.filter(other => tierOf(other) === tierOf(branch)), at = peers.indexOf(branch), count = branch.lights.length;
        const length = tier.length * (count ? 1 + Math.min(count, 14) * .008 : .86);
        return makeBough(branch.id * 31 + index, { id: branch.id, angle: tier.turn + at / peers.length * Math.PI * 2, y: tier.y + (at % 2 ? .55 : -.35), length, width: tier.width, focus: tier.focus,
          leaves: count ? Math.round((130 + Math.min(count, 16) * 30) * tier.length / 9.6) : 0, lights: branch.lights, delay: (tierOf(branch) - 1) * .22 + at * .05 });
      });
      if (options.reduced) draw();
    },
    focus: travel,
    hold(held: boolean) { badgeHeld = held; },
    start() { started = last = performance.now(); resize(); if (!options.reduced) frame = requestAnimationFrame(tick); },
    dispose() {
      cancelAnimationFrame(frame); observer.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      [...filler, ...boughs].forEach(releaseBough);
      [leafShape, coreShape, trunk.geometry, flare.geometry].forEach(shape => shape.dispose()); rings.forEach(ring => { ring.geometry.dispose(); ring.material.dispose(); });
      wood.dispose(); glow.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    }
  };
}
