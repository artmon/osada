import { Sfx } from './audio/sfx';
import { registerSW } from 'virtual:pwa-register';
import { Camera } from './camera/camera';
import { createAiState, updateAi } from './game/ai';
import { CAMERA, MAP_LAYOUT, SIMULATION, WORLD } from './game/constants';
import { createFogGrid, recomputeFog, updateFog } from './game/fog';
import { computeHudLayout, selectionPanelHeight } from './game/hud';
import { createMap } from './game/map';
import type { Command, SimEvent } from './game/types';
import { applyCommand, createWorld, updateWorld } from './game/world';
import { HudInput } from './input/hud';
import { isPointInHud } from './input/hudHit';
import { Keyboard } from './input/keyboard';
import { MinimapInput } from './input/minimap';
import { Mouse } from './input/mouse';
import { Selection } from './input/selection';
import { Renderer } from './render/renderer';

function getCanvasAndContext(): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const element = document.getElementById('game');
  if (!(element instanceof HTMLCanvasElement)) {
    throw new Error('Canvas #game не найден');
  }
  const context = element.getContext('2d');
  if (!context) {
    throw new Error('Не удалось получить 2D-контекст');
  }
  return { canvas: element, ctx: context };
}

const { canvas, ctx } = getCanvasAndContext();

const camera = new Camera({
  worldWidth: WORLD.width,
  worldHeight: WORLD.height,
  minZoom: CAMERA.minZoom,
  maxZoom: CAMERA.maxZoom,
  defaultZoom: CAMERA.defaultZoom,
});
const keyboard = new Keyboard(window);
const mouse = new Mouse(canvas);
const map = createMap();
let world = createWorld(map);
let ai = createAiState(world);
let fog = createFogGrid(map, 'player');
recomputeFog(world, fog);
const renderer = new Renderer(map);
const pendingCommands: Command[] = [];
const frameEvents: SimEvent[] = [];
const sfx = new Sfx();
let paused = false;
let accumulator = 0;
const emit = (command: Command): void => {
  pendingCommands.push(command);
};
const togglePause = (): void => {
  if (world.outcome !== 'playing') return;
  paused = !paused;
  accumulator = 0;
};
const toggleSound = (): void => {
  sfx.toggleMute();
};
window.addEventListener('pointerdown', () => sfx.unlock(), { capture: true, once: true });
window.addEventListener('keydown', () => sfx.unlock(), { capture: true, once: true });

let dpr = 1;
let viewportWidth = 1;
let viewportHeight = 1;
let hudLayout = computeHudLayout(viewportWidth, viewportHeight);

let swallowCanvasClick = false;
const restartMatch = (): void => {
  world = createWorld(map);
  ai = createAiState(world);
  fog = createFogGrid(map, 'player');
  recomputeFog(world, fog);
  focusOnPlayerBase();
  paused = false;
  sfx.resetGate();
  pendingCommands.length = 0;
  accumulator = 0;
  selection.clear();
  swallowCanvasClick = true;
  window.setTimeout(() => {
    swallowCanvasClick = false;
  }, 0);
};

const hudInput = new HudInput(
  canvas,
  () => hudLayout,
  () => world,
  emit,
  restartMatch,
  toggleSound,
  togglePause,
  () => sfx.play('tick'),
);
const selection = new Selection(
  canvas,
  keyboard,
  camera,
  () => world,
  emit,
  (x, y) =>
    swallowCanvasClick ||
    world.outcome !== 'playing' ||
    isPointInHud(hudLayout, x, y, selectionPanelHeight(world, selection.selectedIds)),
  () => sfx.play('tick'),
);
const minimapInput = new MinimapInput(canvas, () => hudLayout, camera, () => world);
const unsubscribePauseKey = keyboard.onKeyDown((e) => {
  if (e.repeat || e.code !== 'KeyP') return;
  togglePause();
});
window.addEventListener('pagehide', () => {
  hudInput.destroy();
  selection.destroy();
  minimapInput.destroy();
  unsubscribePauseKey();
});

function resize(): void {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  viewportWidth = window.innerWidth;
  viewportHeight = window.innerHeight;
  canvas.width = Math.round(viewportWidth * dpr);
  canvas.height = Math.round(viewportHeight * dpr);
  camera.setViewport(viewportWidth, viewportHeight);
  hudLayout = computeHudLayout(viewportWidth, viewportHeight);
}
resize();
window.addEventListener('resize', resize);

// Стартовый вид — своя база (юго-запад карты), а не пустой центр под туманом.
function focusOnPlayerBase(): void {
  const base = MAP_LAYOUT.bases.player.castle;
  camera.centerOn(
    (base.col + base.cols / 2) * WORLD.tileSize,
    (base.row + base.rows / 2) * WORLD.tileSize,
  );
}
focusOnPlayerBase();

function updateCamera(dt: number): void {
  let dx = 0;
  let dy = 0;
  const pan = CAMERA.panSpeedPxPerSec * dt;
  if (keyboard.isDown('ArrowLeft')) dx -= pan;
  if (keyboard.isDown('ArrowRight')) dx += pan;
  if (keyboard.isDown('ArrowUp')) dy -= pan;
  if (keyboard.isDown('ArrowDown')) dy += pan;

  if (mouse.pointerInside) {
    const edge = CAMERA.edgePanSpeedPxPerSec * dt;
    if (mouse.x <= CAMERA.edgePanMarginPx) dx -= edge;
    if (mouse.x >= viewportWidth - CAMERA.edgePanMarginPx) dx += edge;
    if (mouse.y <= CAMERA.edgePanMarginPx) dy -= edge;
    if (mouse.y >= viewportHeight - CAMERA.edgePanMarginPx) dy += edge;
  }

  if (dx !== 0 || dy !== 0) camera.panByScreen(dx, dy);

  const wheel = mouse.consumeWheel();
  if (wheel !== 0) {
    const factor = Math.pow(CAMERA.wheelZoomStep, -wheel / CAMERA.wheelPxPerNotch);
    camera.zoomAt(mouse.x, mouse.y, factor);
  }

  const zoomIn = keyboard.isDown('Equal') || keyboard.isDown('NumpadAdd');
  const zoomOut = keyboard.isDown('Minus') || keyboard.isDown('NumpadSubtract');
  if (zoomIn !== zoomOut) {
    const factor = Math.pow(CAMERA.wheelZoomStep, (zoomIn ? 1 : -1) * CAMERA.keyZoomStepsPerSec * dt);
    camera.zoomAt(viewportWidth / 2, viewportHeight / 2, factor);
  }
}

function stepSimulation(accumulator: number): number {
  const step = SIMULATION.stepSec;
  frameEvents.length = 0;
  while (accumulator >= step) {
    world.events.length = 0;
    for (const command of pendingCommands) applyCommand(world, command);
    pendingCommands.length = 0;
    for (const command of updateAi(world, ai, step)) applyCommand(world, command);
    updateWorld(world, step);
    for (const event of world.events) frameEvents.push(event);
    updateFog(world, fog, step);
    accumulator -= step;
  }
  return accumulator;
}

function render(): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderer.draw(
    ctx,
    camera,
    viewportWidth,
    viewportHeight,
    world,
    fog,
    selection.selectedIds,
    selection.dragRect,
    hudLayout,
    selection.isAttackMoveArmed,
    paused,
    sfx.muted,
  );
  canvas.style.cursor = selection.isAttackMoveArmed ? 'crosshair' : 'default';
}

let lastTime = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  updateCamera(dt);
  if (paused) {
    accumulator = 0;
  } else {
    accumulator = stepSimulation(accumulator + dt);
    sfx.handleEvents(frameEvents, now / 1000);
  }
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// PWA: service worker обновляется автоматически, игра работает офлайн после первой загрузки.
registerSW({
  immediate: true,
  onRegisterError: (error) => console.error('Не удалось зарегистрировать service worker', error),
});
