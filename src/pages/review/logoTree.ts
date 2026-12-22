import * as THREE from "three";
import type { Tone } from "./model";
import { ease, frameJudge, mix, tierOf, type Tree, type TreeBranch, type TreeOptions } from "./treeShared";

/**
 * The Sugihara Grand logo in 3D: two white trees of three equal layers. Measurements
 * follow the logo, so the front view is the logo itself. Each layer carries one row of departments, always facing forward.
 */
const half = 4.7, layerHeight = 7.65, layerStep = 5.35, treeGap = 1.04, ground = .3;
const centres = [-(half + treeGap / 2), half + treeGap / 2];
const rowY = (tier: number) => ground + (tier - 1) * layerStep + .55;
const spacing = 7, signWidth = 204;
const white = new THREE.Color("#f7faf9"), lit = new THREE.Color("#8fdcd3");

const blockColour: Record<Tone, string> = { active: "#3f82e8", hold: "#eca22e", planned: "#8fa6b0", done: "#2fb381", muted: "#6f858e" };
// Two bricks to a row, so a busy department grows into a tower instead of a flat pile.
const perRow = 2, headroom = 2.6, brick = 1.3;

type Block = { mesh: THREE.Mesh; sign: number; project: number; y: number; order: number; shown: number };
type View = { turn: number; tilt: number; distance: number; x: number; y: number; shift: number };
type Sign = { id: number; tier: number; at: THREE.Vector3 };

export function createLogoTree(container: HTMLElement, options: TreeOptions): Tree {
  // Throws where WebGL is missing; the caller then shows the tiles.
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const canvas = renderer.domElement; canvas.setAttribute("aria-hidden", "true"); container.appendChild(canvas);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(26, 1, 1, 250), model = new THREE.Group(); scene.add(model);
  scene.add(new THREE.HemisphereLight("#ffffff", "#2b7f86", 1.5));
  const key = new THREE.DirectionalLight("#ffffff", 2.5); key.position.set(-17, 27, 21); key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048); key.shadow.normalBias = .06; key.shadow.radius = 5;
  Object.assign(key.shadow.camera, { left: -19, right: 19, top: 21, bottom: -17, far: 80 }); scene.add(key);

  const shapes: THREE.BufferGeometry[] = [], paints: THREE.Material[] = [];
  const solid = (shape: THREE.BufferGeometry, paint: THREE.Material) => { shapes.push(shape); if (!paints.includes(paint)) paints.push(paint); const mesh = new THREE.Mesh(shape, paint); mesh.receiveShadow = true; model.add(mesh); return mesh; };

  // A plain teal ground, only there to catch the shadows.
  const floor = solid(new THREE.CylinderGeometry(14, 14, .3, 96), new THREE.MeshStandardMaterial({ color: "#1f868b", roughness: .9 })); floor.position.y = ground - .15;

  // Four-sided layers, one flat side to the front. Layers of the same height share a colour so a row can light up.
  const layerPaint = [1, 2, 3].map(() => new THREE.MeshStandardMaterial({ color: white, roughness: .58, flatShading: true }));
  const layers = centres.flatMap(x => [0, 1, 2].map(level => {
    const shape = new THREE.ConeGeometry(half * Math.SQRT2, layerHeight, 4); shape.rotateY(Math.PI / 4); shape.translate(0, layerHeight / 2, 0);
    const mesh = solid(shape, layerPaint[level]); mesh.position.set(x, ground + level * layerStep, 0); mesh.castShadow = true;
    return { mesh, level };
  }));

  // One slim rail per row ties its signs to the layer behind them.
  const railPaint = new THREE.MeshStandardMaterial({ color: "#2cb8b2", roughness: .5 }); paints.push(railPaint);
  const rowZ = (x: number) => half + 2.4 - Math.abs(x) * .16;
  let rails: THREE.Mesh[] = [], signs: Sign[] = [];
  // One block per project, stacked on its department's sign. Every stack uses the same brick size, so they compare fairly.
  const blockPaint = Object.fromEntries(Object.entries(blockColour).map(([tone, color]) => { const paint = new THREE.MeshStandardMaterial({ color, roughness: .5, emissive: color, emissiveIntensity: .28 }); paints.push(paint); return [tone, paint]; })) as Record<Tone, THREE.MeshStandardMaterial>;
  let blocks: Block[] = [], blockShape: THREE.BoxGeometry | null = null;
  const clearBlocks = () => { blocks.forEach(block => model.remove(block.mesh)); blocks = []; blockShape?.dispose(); blockShape = null; };
  const clearRails = () => { rails.forEach(rail => { model.remove(rail); rail.geometry.dispose(); }); rails = []; };

  let width = 1, height = 1, frame = 0, last = performance.now(), started = last, grown = options.reduced, clock = 0;
  const overview = (): View => ({ turn: 0, tilt: .115, distance: Math.max(55, 102 / Math.max(.5, camera.aspect)), x: 0, y: 8.5, shift: -.045 });
  let view = overview(), from = view, to = view, moved = 1, focused: number | null = null, held = false, sway = options.reduced ? 0 : 1;
  let drag: { x: number; y: number } | null = null, pull = { turn: 0, tilt: 0 };
  const viewFor = (id: number | null): View => {
    const sign = signs.find(item => item.id === id);
    if (!sign) return overview();
    return { turn: -sign.at.x * .014 + .2, tilt: .12, distance: 56 / Math.min(1, Math.max(.6, camera.aspect / 1.7)), x: sign.at.x * .36, y: mix(sign.at.y, 8.7, .35), shift: options.covered() / 2 };
  };
  const judge = options.reduced ? () => undefined : frameJudge(renderer, options.onSlow);
  const colour = new THREE.Color(), world = new THREE.Vector3();

  function draw(delta = 0) {
    const age = (performance.now() - started) / 1000, grow = (delay: number, length = .8) => grown ? 1 : ease(Math.min(1, Math.max(0, (age - delay) / length)));
    if (age > 4) grown = true;
    // The layers settle onto each other from the ground up.
    layers.forEach(({ mesh, level }) => { const t = grow(.15 + level * .28); mesh.scale.setScalar(Math.max(.001, t)); mesh.position.y = ground + level * layerStep + (1 - t) * 2.5; });
    rails.forEach(rail => { rail.visible = focused === null; rail.scale.x = Math.max(.001, grow(1 + (rail.userData.tier as number) * .12)); });
    blocks.forEach(block => {
      const wanted = focused === null || focused === block.sign ? 1 : 0, drop = grow(1.7 + block.order * .055, .45);
      block.shown = options.reduced || !delta ? wanted : block.shown + (wanted - block.shown) * Math.min(1, delta * 7);
      block.mesh.visible = drop * block.shown > .02; block.mesh.scale.setScalar(Math.max(.001, drop * block.shown)); block.mesh.position.y = block.y + (1 - drop) * 1.6;
    });
    const chosen = signs.find(sign => sign.id === focused);
    layerPaint.forEach((paint, level) => { colour.copy(!chosen ? white : chosen.tier === level + 1 ? lit : white); if (chosen && chosen.tier !== level + 1) colour.multiplyScalar(.62); paint.color.lerp(colour, options.reduced || !delta ? 1 : Math.min(1, delta * 5)); });
    const turn = view.turn + pull.turn + (focused === null ? Math.sin(clock * .42) * .05 * sway : 0), tilt = view.tilt + pull.tilt;
    camera.position.set(view.x, view.y + Math.sin(tilt) * view.distance, Math.cos(tilt) * view.distance); camera.lookAt(view.x, view.y, 0);
    camera.setViewOffset(width, height, view.shift * width, 0, width, height);
    model.rotation.y = turn; scene.updateMatrixWorld();
    // Signs shrink together on a small stage, so a row never overlaps itself.
    const perUnit = height / (2 * Math.tan(THREE.MathUtils.degToRad(13)) * view.distance), size = Math.min(1.15, perUnit * spacing * 1.12 / signWidth);
    signs.forEach(sign => {
      const badge = options.badge(sign.id); if (!badge) return;
      model.localToWorld(world.copy(sign.at)).project(camera);
      const opacity = focused === null ? grow(1.25 + sign.tier * .14, .6) : focused === sign.id ? 1 : 0;
      badge.style.transform = `translate(${((world.x + 1) * width / 2).toFixed(1)}px, ${((1 - world.y) * height / 2).toFixed(1)}px) translate(-50%, -50%) scale(${size.toFixed(3)})`;
      const shown = Number(badge.style.opacity || 0), next = options.reduced || !delta ? opacity : shown + (opacity - shown) * Math.min(1, delta * 7);
      badge.style.opacity = next.toFixed(3); badge.style.visibility = next < .03 ? "hidden" : "visible"; badge.style.zIndex = focused === sign.id ? "9" : String(4 - sign.tier);
    });
    renderer.render(scene, camera);
  }
  const ray = new THREE.Raycaster(), aim = new THREE.Vector2(); let pointer: { x: number; y: number } | null = null, over: Block | null = null;
  function point() {
    let next: Block | null = null;
    if (pointer && !drag) { ray.setFromCamera(aim.set(pointer.x / width * 2 - 1, 1 - pointer.y / height * 2), camera); const hit = ray.intersectObjects(blocks.filter(block => block.mesh.visible).map(block => block.mesh))[0]; next = blocks.find(block => block.mesh === hit?.object) ?? null; }
    if (next) options.onLight({ id: next.project, ...pointer! }); else if (over) options.onLight(null);
    over = next; canvas.style.cursor = drag ? "grabbing" : next ? "pointer" : "grab";
  }
  function tick(now: number) {
    frame = requestAnimationFrame(tick);
    const elapsed = now - last, delta = Math.min(.05, elapsed / 1000); last = now; if (grown) judge(elapsed);
    if (moved < 1) { moved = Math.min(1, moved + delta / 1.1); const t = ease(moved); (Object.keys(view) as (keyof View)[]).forEach(name => { view[name] = mix(from[name], to[name], t); }); }
    // The trees turn a few degrees either way and pause while someone points at a sign.
    if (!held && !over && !drag) clock += delta;
    if (!drag) { const back = Math.exp(-delta * 2.6); pull = { turn: pull.turn * back, tilt: pull.tilt * back }; }
    draw(delta); if (pointer) point();
  }
  let travelled = 0;
  const down = (event: PointerEvent) => { drag = { x: event.clientX, y: event.clientY }; travelled = 0; canvas.setPointerCapture(event.pointerId); canvas.style.cursor = "grabbing"; };
  const move = (event: PointerEvent) => {
    const box = container.getBoundingClientRect(); pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
    if (!drag) { if (options.reduced) point(); return; }
    travelled += Math.abs(event.clientX - drag.x) + Math.abs(event.clientY - drag.y);
    pull = { turn: Math.max(-.7, Math.min(.7, pull.turn + (event.clientX - drag.x) * .004)), tilt: Math.max(-.14, Math.min(.4, pull.tilt + (event.clientY - drag.y) * .003)) };
    drag = { x: event.clientX, y: event.clientY }; if (options.reduced) draw();
  };
  const leave = () => { pointer = null; if (over) { over = null; options.onLight(null); } };
  const up = () => { const click = drag && travelled < 6; drag = null; point(); if (click && over && over.sign !== focused) options.onPick(over.sign); if (options.reduced) { pull = { turn: 0, tilt: 0 }; draw(); } };
  canvas.style.cursor = "grab";
  canvas.addEventListener("pointerdown", down); canvas.addEventListener("pointermove", move); canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up); canvas.addEventListener("pointerleave", leave);
  const resize = () => {
    width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
    renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix();
    to = viewFor(focused); if (moved === 1) view = { ...to }; draw();
  };
  const observer = new ResizeObserver(resize); observer.observe(container);
  const lost = (event: Event) => { event.preventDefault(); options.onSlow(); };
  canvas.addEventListener("webglcontextlost", lost);

  return {
    setBranches(branches: TreeBranch[]) {
      clearRails(); clearBlocks();
      signs = branches.map(branch => { const row = branches.filter(other => tierOf(other) === tierOf(branch)), x = (row.indexOf(branch) - (row.length - 1) / 2) * spacing; return { id: branch.id, tier: tierOf(branch), at: new THREE.Vector3(x, rowY(tierOf(branch)), rowZ(x)) }; });
      [1, 2, 3].forEach(tier => {
        const row = signs.filter(sign => sign.tier === tier); if (row.length < 2) return;
        const end = row[row.length - 1].at.x, y = rowY(tier);
        const path = new THREE.CatmullRomCurve3([-1, -.5, 0, .5, 1].map(t => new THREE.Vector3(end * t, y, rowZ(end * t) - .3)));
        const rail = new THREE.Mesh(new THREE.TubeGeometry(path, 40, .09, 6), railPaint); rail.userData.tier = tier; model.add(rail); rails.push(rail);
      });
      const pitch = Math.min(.6, headroom / Math.max(1, Math.ceil(Math.max(0, ...branches.map(branch => branch.lights.length)) / perRow)));
      const shape = blockShape = new THREE.BoxGeometry(brick * .95, pitch * .88, brick * .8);
      branches.forEach((branch, index) => branch.lights.forEach((light, order) => {
        const { at } = signs[index], mesh = new THREE.Mesh(shape, blockPaint[light.tone]); mesh.castShadow = mesh.receiveShadow = true;
        // Rows fill from the left and are centred on the sign, a little right of the champion's crown.
        const y = at.y + 1.42 + pitch * (Math.floor(order / perRow) + .5); mesh.position.set(at.x + .75 + (order % perRow - (perRow - 1) / 2) * brick, y, at.z);
        model.add(mesh); blocks.push({ mesh, sign: branch.id, project: light.id, y, order, shown: 1 });
      }));
      if (options.reduced) draw();
    },
    focus(id) { focused = id; from = { ...view }; to = viewFor(id); moved = options.reduced ? 1 : 0; if (options.reduced) { view = { ...to }; draw(); } },
    hold(next) { held = next; },
    start() { started = last = performance.now(); resize(); if (!options.reduced) frame = requestAnimationFrame(tick); },
    dispose() {
      cancelAnimationFrame(frame); observer.disconnect(); canvas.removeEventListener("webglcontextlost", lost); clearRails(); clearBlocks();
      shapes.forEach(shape => shape.dispose()); paints.forEach(paint => paint.dispose()); key.shadow.map?.dispose(); renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
    }
  };
}
