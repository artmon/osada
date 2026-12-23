import type { Camera } from '../camera/camera';
import { COLORS, COMBAT, RENDER, WORLD } from '../game/constants';
import {
  FOG_STATE,
  fogStateAt,
  isCellVisible,
  isUnitVisibleTo,
  type FogGrid,
} from '../game/fog';
import type { HudLayout } from '../game/hud';
import type { GameMap } from '../game/map';
import type { ScreenRect, Vein } from '../game/types';
import type { World } from '../game/world';
import { BuildingsLayer, type PlacementPreview } from './buildingsLayer';
import { FogLayer } from './fogLayer';
import { HudLayer } from './hud';
import { MapLayer } from './mapLayer';
import { MinimapLayer } from './minimapLayer';
import { UnitsLayer } from './unitsLayer';

const TILE = WORLD.tileSize;

export type { PlacementPreview } from './buildingsLayer';

/**
 * Рендерер: террейн → жилы → затухания и линии атак → постройки и юниты по глубине →
 * туман войны → призрак постройки → рамка выделения → рамка мира → HUD (спека §11).
 */
export class Renderer {
  private readonly mapLayer: MapLayer;
  private readonly fogLayer: FogLayer;
  private readonly minimapLayer: MinimapLayer;
  private readonly unitsLayer = new UnitsLayer();
  private readonly buildingsLayer = new BuildingsLayer();
  private readonly hudLayer = new HudLayer();

  constructor(map: GameMap) {
    this.mapLayer = new MapLayer(map);
    this.fogLayer = new FogLayer(map.cols, map.rows);
    this.minimapLayer = new MinimapLayer(map);
  }

  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    viewportWidth: number,
    viewportHeight: number,
    world: World,
    fog: FogGrid,
    selectedIds: ReadonlySet<number>,
    dragRect: ScreenRect | null,
    hudLayout: HudLayout,
    attackMoveMode = false,
    paused = false,
    muted = false,
    selectedBuildingId: number | null = null,
    placement: PlacementPreview | null = null,
  ): void {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    this.mapLayer.draw(ctx, camera);

    const visible = camera.visibleWorldRect();
    const zoom = camera.currentZoom;
    for (const vein of world.veins) {
      this.drawVein(ctx, camera, vein, world.timeSec, visible, zoom, fog);
    }
    this.drawDeathFades(ctx, camera, world, visible, fog);
    this.drawAttackLines(ctx, camera, world, visible, fog);
    // Плотность пикселей канвы (DPR) — для выбора ступени атласа спрайтов.
    const pixelRatio = viewportWidth > 0 ? ctx.canvas.width / viewportWidth : 1;
    // Постройки и юниты рисуются вперемешку по глубине: кто ниже на экране — тот поверх.
    this.buildingsLayer.prepare(camera, world, fog, pixelRatio, selectedBuildingId);
    this.unitsLayer.draw(ctx, camera, world, selectedIds, fog, pixelRatio, this.buildingsLayer);
    this.buildingsLayer.drawBars(ctx);
    this.fogLayer.draw(ctx, camera, fog);

    if (placement) this.buildingsLayer.drawGhost(ctx, camera, world, placement, pixelRatio);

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

    this.minimapLayer.draw(ctx, camera, hudLayout.minimap, world, fog);
    this.hudLayer.draw(
      ctx,
      viewportWidth,
      viewportHeight,
      hudLayout,
      world,
      selectedIds,
      selectedBuildingId,
      attackMoveMode,
      paused,
      muted,
    );
  }

  private drawDeathFades(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    world: World,
    visible: { x: number; y: number; width: number; height: number },
    fog: FogGrid,
  ): void {
    if (world.fades.length === 0) return;
    const zoom = camera.currentZoom;
    for (const fade of world.fades) {
      // Гибель юнитов рисует UnitsLayer (падение фигурки); здесь — только постройки.
      if (fade.unitType !== undefined) continue;
      if (
        fade.owner !== fog.owner &&
        !isCellVisible(fog, Math.floor(fade.x / TILE), Math.floor(fade.y / TILE))
      ) {
        continue;
      }
      if (
        fade.x + fade.radius < visible.x ||
        fade.x - fade.radius > visible.x + visible.width ||
        fade.y + fade.radius < visible.y ||
        fade.y - fade.radius > visible.y + visible.height
      ) {
        continue;
      }
      const alpha = Math.max(0, Math.min(1, fade.ttl / RENDER.deathFadeSec));
      if (alpha <= 0) continue;
      ctx.globalAlpha = alpha * RENDER.deathFadeAlpha;
      ctx.fillStyle = COLORS.teams[fade.owner];
      ctx.beginPath();
      ctx.arc(camera.screenX(fade.x), camera.screenY(fade.y), fade.radius * zoom, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawAttackLines(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    world: World,
    visible: { x: number; y: number; width: number; height: number },
    fog: FogGrid,
  ): void {
    const zoom = camera.currentZoom;
    for (const unit of world.units) {
      if (unit.attackFlashTtl <= 0) continue;
      if (!isUnitVisibleTo(fog, unit)) continue;
      const x = unit.x;
      const y = unit.y;
      const tx = unit.attackFlashX;
      const ty = unit.attackFlashY;
      if (
        Math.max(x, tx) < visible.x ||
        Math.min(x, tx) > visible.x + visible.width ||
        Math.max(y, ty) < visible.y ||
        Math.min(y, ty) > visible.y + visible.height
      ) {
        continue;
      }
      ctx.globalAlpha =
        Math.min(1, unit.attackFlashTtl / COMBAT.attackFlashSec) * RENDER.attackLineAlpha;
      ctx.strokeStyle = COLORS.attackFlash;
      ctx.lineWidth = RENDER.attackLineWidthPx * zoom;
      ctx.beginPath();
      ctx.moveTo(camera.screenX(x), camera.screenY(y));
      ctx.lineTo(camera.screenX(tx), camera.screenY(ty));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawVein(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    vein: Vein,
    timeSec: number,
    visible: { x: number; y: number; width: number; height: number },
    zoom: number,
    fog: FogGrid,
  ): void {
    const state = fogStateAt(fog, vein.col, vein.row);
    if (state === FOG_STATE.Unknown) return;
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
    ctx.fillStyle =
      state === FOG_STATE.Visible && vein.controller ? COLORS.teams[vein.controller] : COLORS.vein;
    ctx.fill();
    ctx.lineWidth = 1.5 * zoom;
    ctx.strokeStyle = COLORS.veinDark;
    ctx.stroke();
  }
}
