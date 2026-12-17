import { Camera } from './camera/camera';
import { CAMERA, WORLD } from './game/constants';
import { createMap } from './game/map';
import { Keyboard } from './input/keyboard';
import { Mouse } from './input/mouse';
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
const renderer = new Renderer(createMap());

let dpr = 1;
let viewportWidth = 1;
let viewportHeight = 1;

function resize(): void {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  viewportWidth = window.innerWidth;
  viewportHeight = window.innerHeight;
  canvas.width = Math.round(viewportWidth * dpr);
  canvas.height = Math.round(viewportHeight * dpr);
  camera.setViewport(viewportWidth, viewportHeight);
}
resize();
window.addEventListener('resize', resize);

function update(dt: number): void {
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
    const factor = Math.pow(CAMERA.wheelZoomStep, -wheel / 100);
    camera.zoomAt(mouse.x, mouse.y, factor);
  }

  const zoomIn = keyboard.isDown('Equal') || keyboard.isDown('NumpadAdd');
  const zoomOut = keyboard.isDown('Minus') || keyboard.isDown('NumpadSubtract');
  if (zoomIn !== zoomOut) {
    const factor = Math.pow(CAMERA.wheelZoomStep, (zoomIn ? 1 : -1) * CAMERA.keyZoomStepsPerSec * dt);
    camera.zoomAt(viewportWidth / 2, viewportHeight / 2, factor);
  }
}

function render(): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderer.draw(ctx, camera, viewportWidth, viewportHeight);
}

let lastTime = performance.now();
function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  update(dt);
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
