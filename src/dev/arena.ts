import { Camera } from '../camera/camera';
import { CAMERA, MAP_LAYOUT, SIMULATION, WORLD } from '../game/constants';
import { createFogGrid, recomputeFog, updateFog, type FogGrid } from '../game/fog';
import { computeHudLayout } from '../game/hud';
import { createMap, isWalkable } from '../game/map';
import type { PlayerId, UnitType } from '../game/types';
import { spawnUnit } from '../game/units';
import { applyCommand, createWorld, updateWorld, type World } from '../game/world';
import { Renderer } from '../render/renderer';

/**
 * Dev-страница `arena.html`: бой 60 × 60 юнитов настоящим рендерером — проверка
 * анимаций и замер fps (спека `.claude/grafika-i-animatsii.md` §5). В сборку игры не входит.
 * Параметры адреса: `?zoom=2` — зум камеры, `?per=60` — юнитов на сторону,
 * `?at=40,24` — клетка строя игрока, `?base=1` — камера на базе игрока, `?hurt=1` — постройки игрока повреждены (трещины, дым, огонь).
 */

const ARMY: readonly UnitType[] = [
  'infantry',
  'infantry',
  'infantry',
  'infantry',
  'archer',
  'archer',
  'archer',
  'cavalry',
  'cavalry',
  'siege',
];
/** Левый верхний угол строя игрока и противника (клетки), строй — 6 колонок. */
const DEFAULT_ORIGIN = { col: 18, row: 48 };
const ARMY_GAP_TILES = 16;
const FORMATION_COLS = 6;
const RESTART_DELAY_SEC = 2;

const params = new URLSearchParams(window.location.search);
const perSide = Math.max(1, Math.min(200, Number(params.get('per')) || 60));
const zoomParam = Number(params.get('zoom')) || CAMERA.defaultZoom;
const focusBase = params.get('base') === '1';
/** `?at=col,row` — куда поставить строй игрока (противник — правее): посмотреть нужное место карты. */
function parseOrigin(value: string | null): { col: number; row: number } {
  const parts = (value ?? '').split(',').map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return { col: Math.floor(parts[0]), row: Math.floor(parts[1]) };
  }
  return DEFAULT_ORIGIN;
}
const PLAYER_ORIGIN = parseOrigin(params.get('at'));
const AI_ORIGIN = { col: PLAYER_ORIGIN.col + ARMY_GAP_TILES, row: PLAYER_ORIGIN.row };
const hurtBuildings = params.get('hurt') === '1';

function requireCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const element = document.getElementById('arena');
  if (!(element instanceof HTMLCanvasElement)) throw new Error('Не найден canvas #arena');
  const context = element.getContext('2d');
  if (!context) throw new Error('Canvas 2D недоступен');
  return { canvas: element, ctx: context };
}

const { canvas, ctx } = requireCanvas();
const statsElement = document.getElementById('stats');
const map = createMap();
const renderer = new Renderer(map);
const camera = new Camera({
  worldWidth: WORLD.width,
  worldHeight: WORLD.height,
  minZoom: CAMERA.minZoom,
  maxZoom: CAMERA.maxZoom,
  defaultZoom: Math.max(CAMERA.minZoom, Math.min(CAMERA.maxZoom, zoomParam)),
});
const noSelection: ReadonlySet<number> = new Set<number>();

function spawnArmy(world: World, owner: PlayerId, origin: { col: number; row: number }): number[] {
  const ids: number[] = [];
  let slot = 0;
  let skipped = 0;
  while (ids.length < perSide && skipped < 1000) {
    const col = origin.col + (slot % FORMATION_COLS);
    const row = origin.row + Math.floor(slot / FORMATION_COLS);
    slot++;
    if (!isWalkable(world.map, col, row)) {
      skipped++;
      continue;
    }
    ids.push(spawnUnit(world, owner, ARMY[ids.length % ARMY.length], col, row).id);
  }
  if (ids.length < perSide) console.warn(`[arena] ${owner}: поставлено ${ids.length} из ${perSide}`);
  return ids;
}

function startBattle(): { world: World; fog: FogGrid } {
  const world = createWorld(map);
  const playerIds = spawnArmy(world, 'player', PLAYER_ORIGIN);
  const aiIds = spawnArmy(world, 'ai', AI_ORIGIN);
  const midRow = PLAYER_ORIGIN.row + Math.floor(perSide / FORMATION_COLS / 2);
  applyCommand(world, { type: 'attackMove', player: 'player', unitIds: playerIds, col: AI_ORIGIN.col, row: midRow });
  applyCommand(world, { type: 'attackMove', player: 'ai', unitIds: aiIds, col: PLAYER_ORIGIN.col + FORMATION_COLS, row: midRow });
  const fog = createFogGrid(map, 'player');
  recomputeFog(world, fog);
  if (hurtBuildings) {
    // Через одну: сильные повреждения (огонь) и средние (трещины и дым).
    let index = 0;
    for (const building of world.buildings) {
      if (building.owner !== 'player') continue;
      building.hp = building.maxHp * (index++ % 2 === 0 ? 0.2 : 0.4);
    }
  }
  if (focusBase) {
    const castle = MAP_LAYOUT.bases.player.castle;
    camera.centerOn(
      (castle.col + castle.cols / 2) * WORLD.tileSize,
      (castle.row + castle.rows / 2) * WORLD.tileSize,
    );
  } else {
    camera.centerOn(
      ((PLAYER_ORIGIN.col + AI_ORIGIN.col + FORMATION_COLS) / 2) * WORLD.tileSize,
      (midRow + 0.5) * WORLD.tileSize,
    );
  }
  console.info(`[arena] бой ${playerIds.length} × ${aiIds.length}, зум ${camera.currentZoom}`);
  return { world, fog };
}

let viewportWidth = 0;
let viewportHeight = 0;
let dpr = 1;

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
// Бой создаётся после resize: камере нужен размер окна, чтобы встать по центру строя.
let battle = startBattle();

function countAlive(world: World, owner: PlayerId): number {
  let alive = 0;
  for (const unit of world.units) if (unit.owner === owner) alive++;
  return alive;
}

let lastTime = performance.now();
let accumulator = 0;
let finishedAtSec: number | undefined = undefined;
let frames = 0;
let fpsWindowStart = lastTime;
let fps = 0;
let renderMsSum = 0;
let renderMs = 0;

function frame(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - lastTime) / 1000));
  lastTime = now;
  accumulator += dt;
  const { world, fog } = battle;
  while (accumulator >= SIMULATION.stepSec) {
    world.events.length = 0;
    updateWorld(world, SIMULATION.stepSec);
    updateFog(world, fog, SIMULATION.stepSec);
    accumulator -= SIMULATION.stepSec;
  }

  const renderStart = performance.now();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  renderer.draw(
    ctx,
    camera,
    viewportWidth,
    viewportHeight,
    world,
    fog,
    noSelection,
    undefined,
    computeHudLayout(viewportWidth, viewportHeight),
  );
  renderMsSum += performance.now() - renderStart;

  frames++;
  if (now - fpsWindowStart >= 1000) {
    fps = (frames * 1000) / (now - fpsWindowStart);
    renderMs = renderMsSum / frames;
    frames = 0;
    renderMsSum = 0;
    fpsWindowStart = now;
  }
  const player = countAlive(world, 'player');
  const enemy = countAlive(world, 'ai');
  if (statsElement) {
    statsElement.textContent = `fps ${fps.toFixed(0)} · рендер ${renderMs.toFixed(2)} мс · юнитов ${player} × ${enemy} · зум ${camera.currentZoom}`;
  }

  if (player === 0 || enemy === 0) {
    if (finishedAtSec === undefined) finishedAtSec = world.timeSec;
    else if (world.timeSec - finishedAtSec > RESTART_DELAY_SEC) {
      finishedAtSec = undefined;
      battle = startBattle();
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
