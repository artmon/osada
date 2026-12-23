import type { Camera } from '../camera/camera';
import { COLORS, TERRAIN, TERRAIN_ART, WORLD, type Terrain } from '../game/constants';
import { terrainAt, type GameMap } from '../game/map';

const TILE = WORLD.tileSize;
const TAU = Math.PI * 2;
const PALETTE = COLORS.terrain;
const ART = TERRAIN_ART;

/** Детерминированный «шум» по координатам клетки (без Math.random). */
function tileHash(col: number, row: number): number {
  let h = (col * 374761393 + row * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 0xffffffff;
}

function isWater(map: GameMap, col: number, row: number): boolean {
  // За краем карты считаем «то же, что внутри»: берег по границе мира не рисуется.
  if (col < 0 || row < 0 || col >= map.cols || row >= map.rows) return true;
  const terrain = terrainAt(map, col, row);
  return terrain === TERRAIN.WATER || terrain === TERRAIN.BRIDGE;
}

/**
 * Слой карты: террейн пререндерится один раз в offscreen-canvas 3840×2560
 * и блитится видимой частью (спека §11, оформление — `.claude/grafika-i-animatsii.md` §4.3).
 * Декор рисуется только по существующим типам клеток и детерминирован хэшем клетки:
 * проходимость и раскладка карты от него не зависят.
 */
export class MapLayer {
  private readonly canvas: HTMLCanvasElement;

  constructor(map: GameMap) {
    const canvas = document.createElement('canvas');
    canvas.width = WORLD.width;
    canvas.height = WORLD.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось создать offscreen-контекст карты');
    const started = performance.now();
    this.prerender(ctx, map);
    console.info(`[map] террейн ${canvas.width}×${canvas.height} px за ${(performance.now() - started).toFixed(1)} мс`);
    this.canvas = canvas;
  }

  private prerender(ctx: CanvasRenderingContext2D, map: GameMap): void {
    this.drawGround(ctx, map);
    this.drawGrassPatches(ctx, map);
    this.drawShores(ctx, map);
    this.drawGrid(ctx, map);
    this.drawDetails(ctx, map);
    this.drawBridges(ctx, map);
    this.drawTrees(ctx, map);
  }

  /** Базовая заливка клеток. */
  private drawGround(ctx: CanvasRenderingContext2D, map: GameMap): void {
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        const terrain = terrainAt(map, col, row);
        const roll = tileHash(col, row);
        ctx.fillStyle = groundColor(terrain, roll);
        ctx.fillRect(col * TILE, row * TILE, TILE, TILE);
      }
    }
  }

  /** Крупные мягкие пятна поверх травы и леса: луг не выглядит шахматной доской. */
  private drawGrassPatches(ctx: CanvasRenderingContext2D, map: GameMap): void {
    ctx.save();
    // Пятна не должны заходить на воду и мосты.
    ctx.beginPath();
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        if (!isWater(map, col, row)) ctx.rect(col * TILE, row * TILE, TILE, TILE);
      }
    }
    ctx.clip();
    ctx.globalAlpha = ART.patchAlpha;
    const step = ART.patchStepTiles;
    for (let row = 0; row < map.rows; row += step) {
      for (let col = 0; col < map.cols; col += step) {
        const roll = tileHash(col + 201, row + 77);
        const x = (col + tileHash(col + 5, row + 131) * step) * TILE;
        const y = (row + tileHash(col + 89, row + 13) * step) * TILE;
        ctx.fillStyle = roll > 0.5 ? PALETTE.plainPatchLight : PALETTE.plainPatchDark;
        ctx.beginPath();
        ctx.ellipse(x, y, ART.patchRadiusPx * (0.6 + roll * 0.8), ART.patchRadiusPx * (0.4 + roll * 0.5), roll * TAU, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** Песчаная кромка с пеной там, где вода граничит с сушей. */
  private drawShores(ctx: CanvasRenderingContext2D, map: GameMap): void {
    const shore = ART.shorePx;
    const foam = ART.foamPx;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        if (terrainAt(map, col, row) !== TERRAIN.WATER) continue;
        const x = col * TILE;
        const y = row * TILE;
        const roll = tileHash(col, row);
        if (roll < ART.waveChance) {
          ctx.strokeStyle = PALETTE.waterWave;
          ctx.lineWidth = 1.5;
          ctx.lineCap = 'round';
          ctx.globalAlpha = 0.6;
          const waveY = y + 7 + Math.floor(roll * 14);
          ctx.beginPath();
          ctx.moveTo(x + 5, waveY);
          ctx.quadraticCurveTo(x + 10, waveY - 3, x + 15, waveY);
          ctx.quadraticCurveTo(x + 20, waveY + 3, x + 25, waveY);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        if (!isWater(map, col - 1, row)) {
          ctx.fillStyle = PALETTE.shore;
          ctx.fillRect(x, y, shore, TILE);
          ctx.fillStyle = PALETTE.shoreFoam;
          ctx.fillRect(x + shore, y, foam, TILE);
        }
        if (!isWater(map, col + 1, row)) {
          ctx.fillStyle = PALETTE.shore;
          ctx.fillRect(x + TILE - shore, y, shore, TILE);
          ctx.fillStyle = PALETTE.shoreFoam;
          ctx.fillRect(x + TILE - shore - foam, y, foam, TILE);
        }
        if (!isWater(map, col, row - 1)) {
          ctx.fillStyle = PALETTE.shore;
          ctx.fillRect(x, y, TILE, shore);
          ctx.fillStyle = PALETTE.shoreFoam;
          ctx.fillRect(x, y + shore, TILE, foam);
        }
        if (!isWater(map, col, row + 1)) {
          ctx.fillStyle = PALETTE.shore;
          ctx.fillRect(x, y + TILE - shore, TILE, shore);
          ctx.fillStyle = PALETTE.shoreFoam;
          ctx.fillRect(x, y + TILE - shore - foam, TILE, foam);
        }
      }
    }
  }

  /** Едва заметная сетка клеток — ориентир для размещения построек. */
  private drawGrid(ctx: CanvasRenderingContext2D, map: GameMap): void {
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let col = 0; col <= map.cols; col++) {
      const x = Math.min(WORLD.width - 0.5, col * TILE) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, WORLD.height);
    }
    for (let row = 0; row <= map.rows; row++) {
      const y = Math.min(WORLD.height - 0.5, row * TILE) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(WORLD.width, y);
    }
    ctx.stroke();
  }

  /** Пучки травы, цветы и камни на лугу. */
  private drawDetails(ctx: CanvasRenderingContext2D, map: GameMap): void {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        if (terrainAt(map, col, row) !== TERRAIN.PLAIN) continue;
        const x = col * TILE;
        const y = row * TILE;
        if (tileHash(col + 51, row + 7) < ART.tuftChance) {
          const gx = x + 6 + tileHash(col + 9, row + 41) * 18;
          const gy = y + 10 + tileHash(col + 77, row + 3) * 16;
          ctx.strokeStyle = PALETTE.tuft;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(gx - 3, gy);
          ctx.lineTo(gx - 4.5, gy - 5);
          ctx.moveTo(gx, gy);
          ctx.lineTo(gx, gy - 7);
          ctx.moveTo(gx + 3, gy);
          ctx.lineTo(gx + 4.5, gy - 5);
          ctx.stroke();
        }
        const flowerRoll = tileHash(col + 113, row + 59);
        if (flowerRoll < ART.flowerChance) {
          const colors = PALETTE.flowers;
          const color = colors[Math.floor((flowerRoll / ART.flowerChance) * colors.length) % colors.length];
          for (let i = 0; i < 3; i++) {
            const fx = x + 5 + tileHash(col + i * 31, row + 17) * 22;
            const fy = y + 5 + tileHash(col + 23, row + i * 47) * 22;
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(fx, fy, 1.7, 0, TAU);
            ctx.fill();
            ctx.fillStyle = PALETTE.flowers[1];
            ctx.beginPath();
            ctx.arc(fx, fy, 0.7, 0, TAU);
            ctx.fill();
          }
        }
        if (tileHash(col + 7, row + 211) < ART.stoneChance) {
          const sx = x + 9 + tileHash(col + 61, row + 19) * 14;
          const sy = y + 12 + tileHash(col + 37, row + 83) * 12;
          ctx.lineWidth = ART.outlinePx;
          ctx.strokeStyle = PALETTE.outline;
          ctx.fillStyle = PALETTE.stoneDark;
          ctx.beginPath();
          ctx.ellipse(sx + 4, sy + 1, 4, 3, 0, 0, TAU);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = PALETTE.stone;
          ctx.beginPath();
          ctx.ellipse(sx, sy, 5, 3.8, 0, 0, TAU);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
  }

  /** Дощатые мосты с перилами по краям пролёта. */
  private drawBridges(ctx: CanvasRenderingContext2D, map: GameMap): void {
    const rail = ART.bridgeRailPx;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        if (terrainAt(map, col, row) !== TERRAIN.BRIDGE) continue;
        const x = col * TILE;
        const y = row * TILE;
        ctx.fillStyle = PALETTE.bridge;
        ctx.fillRect(x, y, TILE, TILE);
        // Доски лежат поперёк хода: мост тянется вдоль оси, где у него есть соседи-мосты.
        const alongX =
          terrainAt(map, col - 1, row) === TERRAIN.BRIDGE || terrainAt(map, col + 1, row) === TERRAIN.BRIDGE;
        ctx.strokeStyle = PALETTE.bridgePlank;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let offset = ART.bridgePlankPx; offset < TILE; offset += ART.bridgePlankPx) {
          if (alongX) {
            ctx.moveTo(x + offset + 0.5, y);
            ctx.lineTo(x + offset + 0.5, y + TILE);
          } else {
            ctx.moveTo(x, y + offset + 0.5);
            ctx.lineTo(x + TILE, y + offset + 0.5);
          }
        }
        ctx.stroke();
        ctx.fillStyle = PALETTE.bridgeRail;
        if (terrainAt(map, col, row - 1) === TERRAIN.WATER) ctx.fillRect(x, y, TILE, rail);
        if (terrainAt(map, col, row + 1) === TERRAIN.WATER) ctx.fillRect(x, y + TILE - rail, TILE, rail);
        if (terrainAt(map, col - 1, row) === TERRAIN.WATER) ctx.fillRect(x, y, rail, TILE);
        if (terrainAt(map, col + 1, row) === TERRAIN.WATER) ctx.fillRect(x + TILE - rail, y, rail, TILE);
      }
    }
  }

  /** Деревья: рисуются по рядам сверху вниз, нижние кроны перекрывают верхние. */
  private drawTrees(ctx: CanvasRenderingContext2D, map: GameMap): void {
    ctx.lineWidth = ART.outlinePx;
    ctx.strokeStyle = PALETTE.outline;
    for (let row = 0; row < map.rows; row++) {
      for (let col = 0; col < map.cols; col++) {
        if (terrainAt(map, col, row) !== TERRAIN.FOREST) continue;
        const x = col * TILE;
        const y = row * TILE;
        this.drawTree(
          ctx,
          x + 9 + tileHash(col + 17, row + 5) * 14,
          y + 20 + tileHash(col + 3, row + 29) * 9,
          0.85 + tileHash(col + 41, row + 67) * 0.35,
        );
        if (tileHash(col + 149, row + 31) < ART.secondTreeChance) {
          this.drawTree(
            ctx,
            x + 20 + tileHash(col + 71, row + 11) * 9,
            y + 27 + tileHash(col + 13, row + 97) * 4,
            0.7 + tileHash(col + 5, row + 173) * 0.25,
          );
        }
      }
    }
  }

  /** Дерево с основанием ствола в (x, y): ствол и крона из трёх кругов. */
  private drawTree(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number): void {
    const r = ART.treeCanopyPx * scale;
    const trunk = ART.treeTrunkPx * scale;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.8, r * 0.3, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = PALETTE.trunk;
    ctx.beginPath();
    ctx.rect(x - 1.8 * scale, y - trunk, 3.6 * scale, trunk);
    ctx.fill();
    ctx.stroke();
    const cy = y - trunk - r * 0.55;
    ctx.fillStyle = PALETTE.canopyDark;
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = PALETTE.canopy;
    ctx.beginPath();
    ctx.arc(x - r * 0.12, cy - r * 0.14, r * 0.8, 0, TAU);
    ctx.fill();
    ctx.fillStyle = PALETTE.canopyLight;
    ctx.beginPath();
    ctx.arc(x - r * 0.3, cy - r * 0.34, r * 0.42, 0, TAU);
    ctx.fill();
  }

  /** Нарисовать только видимую часть карты. */
  draw(ctx: CanvasRenderingContext2D, camera: Camera): void {
    const visible = camera.visibleWorldRect();
    const left = Math.max(0, Math.floor(visible.x));
    const top = Math.max(0, Math.floor(visible.y));
    const right = Math.min(WORLD.width, Math.ceil(visible.x + visible.width));
    const bottom = Math.min(WORLD.height, Math.ceil(visible.y + visible.height));
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return;
    const dest = camera.worldToScreen(left, top);
    const zoom = camera.currentZoom;
    // Сглаживание включено: рисованная местность и спрайты из атласа масштабируются мягко.
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.canvas, left, top, width, height, dest.x, dest.y, width * zoom, height * zoom);
  }
}

function groundColor(terrain: Terrain, roll: number): string {
  if (terrain === TERRAIN.WATER) return roll > 0.5 ? PALETTE.water : PALETTE.waterAlt;
  if (terrain === TERRAIN.BRIDGE) return PALETTE.waterDeep;
  if (terrain === TERRAIN.FOREST) return roll > 0.5 ? PALETTE.forest : PALETTE.forestAlt;
  return roll > 0.75 ? PALETTE.plainDry : roll > 0.4 ? PALETTE.plainAlt : PALETTE.plain;
}
