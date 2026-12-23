import { Sfx } from './audio/sfx';
import { registerSW } from 'virtual:pwa-register';
import { Camera } from './camera/camera';
import { createAiState, updateAi } from './game/ai';
import { CAMERA, MAP_LAYOUT, SIMULATION, WORLD } from './game/constants';
import { createFogGrid, recomputeFog, updateFog } from './game/fog';
import { computeHudLayout, resolveHudPanel, selectionPanelHeight, type HudLayout } from './game/hud';
import { createMap } from './game/map';
import type { Command, SimEvent } from './game/types';
import { applyCommand, createWorld, updateWorld } from './game/world';
import { CameraPanInput } from './input/cameraPan';
import { HudInput } from './input/hud';
import { isPointInHud } from './input/hudHit';
import { Keyboard } from './input/keyboard';
import { MinimapInput } from './input/minimap';
import { Mouse } from './input/mouse';
import { Selection } from './input/selection';
import { Renderer, type PlacementPreview } from './render/renderer';
import { HelpDialog } from './ui/help';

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
const help = new HelpDialog(document.body);
let paused = false;
let accumulator = 0;
/** Вышла новая версия: страница перезагрузится, когда это не оборвёт партию. */
let reloadPending = false;
let playerActed = false;
const emit = (command: Command): void => {
  playerActed = true;
  // Сдача на паузе снимает паузу: иначе приказ ждал бы, пока её снимут вручную.
  if (command.type === 'surrender') paused = false;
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
let hudLayout: HudLayout = computeHudLayout(viewportWidth, viewportHeight);

let swallowCanvasClick = false;
const restartMatch = (): void => {
  if (reloadPending) {
    window.location.reload();
    return;
  }
  playerActed = false;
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

let selection: Selection;
const refreshLayout = (): HudLayout => {
  hudLayout = computeHudLayout(
    viewportWidth,
    viewportHeight,
    resolveHudPanel(world, selection.selectedIds, selection.selectedBuildingId),
  );
  return hudLayout;
};
const selectionHeight = (): number =>
  selectionPanelHeight(world, selection.selectedIds, selection.selectedBuildingId);
const hudInput = new HudInput(
  canvas,
  () => refreshLayout(),
  () => world,
  emit,
  restartMatch,
  toggleSound,
  togglePause,
  () => sfx.play('tick'),
  {
    getSelectedBuildingId: () => selection.selectedBuildingId,
    getSelectionHeight: selectionHeight,
    onBeginPlacement: (kind) => selection.beginPlacement(kind),
    onOpenHelp: () => help.open(),
  },
);
selection = new Selection(
  canvas,
  keyboard,
  camera,
  () => world,
  () => fog,
  emit,
  (x, y) =>
    swallowCanvasClick ||
    world.outcome !== 'playing' ||
    isPointInHud(refreshLayout(), x, y, selectionHeight()),
  () => sfx.play('tick'),
);
const cameraPan = new CameraPanInput(canvas, camera, () => selection.cancelOrDeselect());
const minimapInput = new MinimapInput(canvas, () => hudLayout, camera, () => world);
const unsubscribeGameKeys = keyboard.onKeyDown((e) => {
  if (e.repeat) return;
  if (e.code === 'KeyP') togglePause();
  else if (e.code === 'KeyH' && !keyboard.modifierHeld) help.open();
});
window.addEventListener('pagehide', (e) => {
  // Страница ушла в bfcache и может вернуться кнопкой «Назад» — ввод должен остаться живым.
  if (e.persisted) return;
  hudInput.destroy();
  selection.destroy();
  cameraPan.destroy();
  minimapInput.destroy();
  unsubscribeGameKeys();
});

function resize(): void {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  viewportWidth = window.innerWidth;
  viewportHeight = window.innerHeight;
  canvas.width = Math.round(viewportWidth * dpr);
  canvas.height = Math.round(viewportHeight * dpr);
  camera.setViewport(viewportWidth, viewportHeight);
  refreshLayout();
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
  // Ctrl/Alt/Meta зажаты — не двигаем камеру, чтобы не мешать Ctrl+A и отрядам.
  if (!keyboard.modifierHeld) {
    if (keyboard.isDown('ArrowLeft') || keyboard.isDown('KeyA')) dx -= pan;
    if (keyboard.isDown('ArrowRight') || keyboard.isDown('KeyD')) dx += pan;
    if (keyboard.isDown('ArrowUp') || keyboard.isDown('KeyW')) dy -= pan;
    if (keyboard.isDown('ArrowDown') || keyboard.isDown('KeyS')) dy += pan;
  }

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

function placementPreview(): PlacementPreview | undefined {
  const kind = selection.placementKind;
  if (!kind || !mouse.pointerInside) return undefined;
  if (isPointInHud(refreshLayout(), mouse.x, mouse.y, selectionHeight())) return undefined;
  const point = camera.screenToWorld(mouse.x, mouse.y);
  const col = Math.floor(point.x / WORLD.tileSize);
  const row = Math.floor(point.y / WORLD.tileSize);
  if (col < 0 || row < 0 || col >= WORLD.cols || row >= WORLD.rows) return undefined;
  return { kind, col, row };
}

function render(): void {
  const layout = refreshLayout();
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
    layout,
    selection.isAttackMoveArmed,
    paused,
    sfx.muted,
    selection.selectedBuildingId,
    placementPreview(),
  );
  canvas.style.cursor = cameraPan.isDragging
    ? 'grabbing'
    : selection.isPlacementMode || selection.isAttackMoveArmed
      ? 'crosshair'
      : 'default';
}

let lastTime = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  // Пока открыта инструкция, партия и камера стоят; пауза игрока при этом не меняется.
  if (!help.isOpen) updateCamera(dt);
  if (paused || help.isOpen) {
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
// Перезагрузка на новую версию — сразу, пока игрок не отдал ни одного приказа и не читает инструкцию, иначе по «Ещё раз».
registerSW({
  immediate: true,
  onNeedReload: () => {
    if (playerActed || help.isOpen) reloadPending = true;
    else window.location.reload();
  },
  onRegisterError: (error) => console.error('Не удалось зарегистрировать service worker', error),
});
