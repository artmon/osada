import type { Camera } from '../camera/camera';
import { COLORS, RENDER, TERRAIN_ART, WORLD } from '../game/constants';
import {
  FOG_STATE,
  fogStateAt,
  type FogGrid,
} from '../game/fog';
import type { HudLayout } from '../game/hud';
import type { GameMap } from '../game/map';
import type { ScreenRect, Vein } from '../game/types';
import type { World } from '../game/world';
import { BuildingsLayer, type PlacementPreview } from './buildingsLayer';
import { FogLayer } from './fogLayer';
import { FxLayer } from './fxLayer';
import { HudLayer } from './hud';
import { MapLayer } from './mapLayer';
import { MinimapLayer } from './minimapLayer';
import { drawVeinSprite } from './sprites/veinSprite';
import { atlasScaleFor } from './sprites/unitAnimation';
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
  private readonly fxLayer = new FxLayer();
  private readonly hudLayer = new HudLayer(this.unitsLayer.atlas, this.buildingsLayer.atlas);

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
    dragRect: ScreenRect | undefined,
    hudLayout: HudLayout,
    attackMoveMode = false,
    paused = false,
    muted = false,
    selectedBuildingId: number | undefined = undefined,
    placement: PlacementPreview | undefined = undefined,
  ): void {
    ctx.fillStyle = COLORS.outside;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);

    this.mapLayer.draw(ctx, camera);

    const visible = camera.visibleWorldRect();
    const zoom = camera.currentZoom;
    for (const vein of world.veins) {
      this.drawVein(ctx, camera, vein, world.timeSec, visible, zoom, fog);
    }
    // Плотность пикселей канвы (DPR) — для выбора ступени атласа спрайтов.
    const pixelRatio = viewportWidth > 0 ? ctx.canvas.width / viewportWidth : 1;
    // Постройки и юниты рисуются вперемешку по глубине: кто ниже на экране — тот поверх.
    this.buildingsLayer.prepare(camera, world, fog, pixelRatio, selectedBuildingId);
    this.unitsLayer.draw(ctx, camera, world, selectedIds, fog, pixelRatio, this.buildingsLayer);
    // Снаряды и частицы — поверх фигурок и построек, под полосами здоровья и туманом.
    this.fxLayer.draw(ctx, camera, world, fog, paused);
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
      atlasScaleFor(zoom, pixelRatio),
    );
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
    // Запас отсечения — рисунок вместе с кольцом владельца.
    const size = TERRAIN_ART.veinSizePx * 1.02 + TERRAIN_ART.veinRingPx;
    if (
      cxWorld + size < visible.x ||
      cxWorld - size > visible.x + visible.width ||
      cyWorld + size < visible.y ||
      cyWorld - size * 1.5 > visible.y + visible.height
    ) {
      return;
    }
    const controller = state === FOG_STATE.Visible ? vein.controller : undefined;
    ctx.save();
    ctx.translate(camera.screenX(cxWorld), camera.screenY(cyWorld));
    ctx.scale(zoom, zoom);
    drawVeinSprite(ctx, controller ? COLORS.teams[controller] : undefined, timeSec, vein.col * 7 + vein.row * 13);
    ctx.restore();
  }
}
