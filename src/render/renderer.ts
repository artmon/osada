import type { Camera } from '../camera/camera';
import { COLORS, RENDER, WORLD } from '../game/constants';
import type { GameMap } from '../game/map';
import type { Building, ScreenRect, Vein } from '../game/types';
import type { World } from '../game/world';
import { MapLayer } from './mapLayer';
import { UnitsLayer } from './unitsLayer';

const TILE = WORLD.tileSize;

/** Рендерер: террейн → жилы и постройки → юниты → рамка выделения → рамка мира. */
export class Renderer {
  private readonly mapLayer: MapLayer;
  private readonly unitsLayer = new UnitsLayer();

  constructor(map: GameMap) {
    this.mapLayer = new MapLayer(map);
  }

  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    viewportWidth: number,
    viewportHeight: number,
    world: World,
    selectedIds: ReadonlySet<number>,
    dragRect: ScreenRect | null,
  ): void {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    this.mapLayer.draw(ctx, camera);

    const visible = camera.visibleWorldRect();
    const zoom = camera.currentZoom;
    for (const vein of world.veins) {
      this.drawVein(ctx, camera, vein, world.timeSec, visible, zoom);
    }
    for (const building of world.buildings) {
      this.drawBuilding(ctx, camera, building, visible, zoom);
    }

    this.unitsLayer.draw(ctx, camera, world.units, selectedIds);

    if (dragRect && (dragRect.width > 0 || dragRect.height > 0)) {
      ctx.fillStyle = RENDER.selectionRectFill;
      ctx.fillRect(dragRect.x, dragRect.y, dragRect.width, dragRect.height);
      ctx.strokeStyle = COLORS.selection;
      ctx.lineWidth = RENDER.selectionRectLinePx;
      ctx.strokeRect(dragRect.x, dragRect.y, dragRect.width, dragRect.height);
    }

    const topLeft = camera.worldToScreen(0, 0);
    const bottomRight = camera.worldToScreen(WORLD.width, WORLD.height);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = RENDER.borderWidth;
    ctx.strokeRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);

    ctx.fillStyle = COLORS.hint;
    ctx.font = `${RENDER.hintFontPx}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      'ЛКМ/рамка — выделение, ПКМ — идти, S — стоп, Esc — снять, Ctrl+A — все, Ctrl+1–9 / 1–9 — отряды, колесо и +/− — зум.',
      RENDER.hintMargin,
      RENDER.hintMargin,
    );
  }

  private drawVein(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    vein: Vein,
    timeSec: number,
    visible: { x: number; y: number; width: number; height: number },
    zoom: number,
  ): void {
    const cxWorld = (vein.col + 0.5) * TILE;
    const cyWorld = (vein.row + 0.5) * TILE;
    const half = RENDER.veinHalfSizePx * zoom;
    if (
      cxWorld + RENDER.veinHalfSizePx < visible.x ||
      cxWorld - RENDER.veinHalfSizePx > visible.x + visible.width ||
      cyWorld + RENDER.veinHalfSizePx < visible.y ||
      cyWorld - RENDER.veinHalfSizePx > visible.y + visible.height
    ) {
      return;
    }
    const cx = camera.screenX(cxWorld);
    const cy = camera.screenY(cyWorld);
    const pulse = 1 + Math.sin(timeSec * Math.PI * 2 * RENDER.veinPulseHz) * RENDER.veinPulseAmplitude;
    const size = half * pulse;
    ctx.beginPath();
    ctx.moveTo(cx, cy - size);
    ctx.lineTo(cx + size, cy);
    ctx.lineTo(cx, cy + size);
    ctx.lineTo(cx - size, cy);
    ctx.closePath();
    ctx.fillStyle = COLORS.vein;
    ctx.fill();
    ctx.lineWidth = 1.5 * zoom;
    ctx.strokeStyle = COLORS.veinDark;
    ctx.stroke();
  }

  private drawBuilding(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    building: Building,
    visible: { x: number; y: number; width: number; height: number },
    zoom: number,
  ): void {
    const left = building.col * TILE;
    const top = building.row * TILE;
    const width = building.cols * TILE;
    const height = building.rows * TILE;
    if (
      left + width < visible.x ||
      left > visible.x + visible.width ||
      top + height < visible.y ||
      top > visible.y + visible.height
    ) {
      return;
    }
    const team = COLORS.teams[building.owner];
    const inset = RENDER.buildingInsetPx * zoom;
    const sx = camera.screenX(left + RENDER.buildingInsetPx);
    const sy = camera.screenY(top + RENDER.buildingInsetPx);
    const sw = width * zoom - inset * 2;
    const sh = height * zoom - inset * 2;

    if (building.kind === 'castle') {
      ctx.fillStyle = COLORS.buildings.castle;
      ctx.fillRect(sx, sy, sw, sh);
      ctx.lineWidth = Math.max(1.5, 3 * zoom);
      ctx.strokeStyle = team;
      ctx.strokeRect(sx, sy, sw, sh);
      // Зубцы по верхнему краю.
      const count = RENDER.buildingBattlements;
      const crenel = sw / (count * 2 - 1);
      ctx.fillStyle = team;
      for (let i = 0; i < count; i++) {
        ctx.fillRect(sx + i * crenel * 2, sy - crenel * 0.7, crenel, crenel * 0.9);
      }
      return;
    }

    if (building.kind === 'tower') {
      const towerWidth = sw * 0.55;
      const tx = sx + (sw - towerWidth) / 2;
      const towerTop = sy + sh * 0.12;
      const towerHeight = sh * 0.76;
      ctx.fillStyle = team;
      ctx.fillRect(tx, towerTop, towerWidth, towerHeight);
      ctx.fillStyle = COLORS.buildings.towerRoof;
      ctx.beginPath();
      ctx.moveTo(tx - towerWidth * 0.15, towerTop);
      ctx.lineTo(tx + towerWidth / 2, sy - sh * 0.08);
      ctx.lineTo(tx + towerWidth * 1.15, towerTop);
      ctx.closePath();
      ctx.fill();
      return;
    }

    // Стена — плита с обводкой цвета команды.
    ctx.fillStyle = COLORS.buildings.wall;
    ctx.fillRect(sx, sy, sw, sh);
    ctx.lineWidth = Math.max(1, 1.5 * zoom);
    ctx.strokeStyle = COLORS.buildings.wallBorder;
    ctx.strokeRect(sx, sy, sw, sh);
    ctx.fillStyle = team;
    ctx.fillRect(sx, sy + sh - Math.max(2, 3 * zoom), sw, Math.max(2, 3 * zoom));
  }
}
