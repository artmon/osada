import type { Camera } from '../camera/camera';
import { BUILDINGS, COLORS, FX, RENDER, SPRITES, WORLD } from '../game/constants';
import { canPlaceBuilding } from '../game/construction';
import { isBuildingVisibleTo, type FogGrid } from '../game/fog';
import type { BuildableBuildingKind, Building } from '../game/types';
import type { World } from '../game/world';
import type { DepthOccluders } from './depth';
import { BuildingAtlas } from './sprites/buildingAtlas';
import {
  BUILDING_FLAG,
  BUILDING_RISE,
  MINE_GOLD,
  WORKSHOP_CHIMNEY,
  drawBuildingCracks,
  drawBuildingFlag,
} from './sprites/buildingSprites';
import { P, sparkle, teamPalette } from './sprites/primitives';
import { buildingDamageLevel, constructionReveal, cyclePhase } from './sprites/buildingState';
import { atlasScaleFor, sortIndicesByKey } from './sprites/unitAnimation';

const TILE = WORLD.tileSize;
const TAU = Math.PI * 2;

export interface PlacementPreview {
  kind: BuildableBuildingKind;
  col: number;
  row: number;
}

/**
 * Отрисовка построек (спека `.claude/grafika-i-animatsii.md` §4.2): спрайты из атласа,
 * «вырастание» в лесах при стройке, трещины/дым/огонь при повреждениях, призрак
 * размещения. Постройки сортируются по нижней кромке и выдаются вперемешку с юнитами
 * через `DepthOccluders`. Только чтение мира, без аллокаций на постройку за кадр.
 */
export class BuildingsLayer implements DepthOccluders {
  /** Атлас общий с HUD: иконки построек — те же спрайты. */
  readonly atlas = new BuildingAtlas();
  private readonly palettes = {
    player: teamPalette(COLORS.teams.player),
    ai: teamPalette(COLORS.teams.ai),
  };
  private order = new Int32Array(128);
  private sortKeys = new Float64Array(128);
  private count = 0;
  private cursor = 0;
  private buildings: readonly Building[] = [];
  private camera: Camera | undefined = undefined;
  private atlasScale = 1;
  private timeSec = 0;
  private selectedId: number | undefined = undefined;

  /** Отбирает видимые постройки кадра и упорядочивает их по глубине. */
  prepare(
    camera: Camera,
    world: World,
    fog: FogGrid,
    pixelRatio: number,
    selectedBuildingId: number | undefined,
  ): void {
    const buildings = world.buildings;
    this.buildings = buildings;
    this.camera = camera;
    this.atlasScale = atlasScaleFor(camera.currentZoom, pixelRatio);
    this.timeSec = world.timeSec;
    this.selectedId = selectedBuildingId;
    this.cursor = 0;
    this.count = 0;
    if (buildings.length > this.order.length) {
      const capacity = Math.max(buildings.length, this.order.length * 2);
      this.order = new Int32Array(capacity);
      this.sortKeys = new Float64Array(capacity);
    }
    const visible = camera.visibleWorldRect();
    const pad = SPRITES.buildingPadPx;
    for (let i = 0; i < buildings.length; i++) {
      const building = buildings[i];
      const bottom = (building.row + building.rows) * TILE;
      this.sortKeys[i] = bottom;
      if (!isBuildingVisibleTo(fog, building)) continue;
      const left = building.col * TILE;
      const top = building.row * TILE - BUILDING_RISE[building.kind];
      if (
        left + building.cols * TILE + pad < visible.x ||
        left - pad > visible.x + visible.width ||
        bottom + pad < visible.y ||
        // Запас сверху — на дым повреждённого здания.
        top - SPRITES.damageSmokeRisePx - pad > visible.y + visible.height
      ) {
        continue;
      }
      this.order[this.count++] = i;
    }
    sortIndicesByKey(this.order, this.count, this.sortKeys);
  }

  drawUpTo(ctx: CanvasRenderingContext2D, worldY: number): void {
    while (this.cursor < this.count && this.sortKeys[this.order[this.cursor]] <= worldY) {
      this.drawOne(ctx, this.buildings[this.order[this.cursor]]);
      this.cursor++;
    }
  }

  flush(ctx: CanvasRenderingContext2D): void {
    while (this.cursor < this.count) {
      this.drawOne(ctx, this.buildings[this.order[this.cursor]]);
      this.cursor++;
    }
  }

  private drawOne(ctx: CanvasRenderingContext2D, building: Building): void {
    const camera = this.camera;
    if (!camera) return;
    const zoom = camera.currentZoom;
    const left = camera.screenX(building.col * TILE);
    const top = camera.screenY(building.row * TILE);
    const width = building.cols * TILE * zoom;
    const height = building.rows * TILE * zoom;

    if (building.complete === false) {
      this.atlas.drawScaffold(ctx, this.atlasScale, building.kind, left, top, zoom);
      const reveal = constructionReveal(building.progressSec, BUILDINGS[building.kind].buildTimeSec);
      this.atlas.drawBuilding(ctx, this.atlasScale, building.kind, building.owner, left, top, zoom, reveal);
      return;
    }

    this.atlas.drawBuilding(ctx, this.atlasScale, building.kind, building.owner, left, top, zoom);
    const damage = buildingDamageLevel(building.hp, building.maxHp);
    const alive = BUILDING_FLAG[building.kind] !== undefined || building.kind === 'workshop';
    if (alive || damage > 0) {
      ctx.save();
      ctx.translate(left, top);
      ctx.scale(zoom, zoom);
      if (alive) this.drawLife(ctx, building);
      if (damage > 0) drawBuildingCracks(ctx, building.kind, damage);
      ctx.restore();
    }
    if (damage === 0) return;
    if (damage >= 2) this.drawFire(ctx, building, left, top, width, height, zoom);
    this.drawSmoke(ctx, building, left, top, width, zoom);
  }

  /**
   * «Живой мир» (спека §4.5): флаг на ветру, дым из трубы мастерской, блеск золота в шахте.
   * Рисуется в координатах спрайта; фазы — от времени симуляции (на паузе замирают).
   */
  private drawLife(ctx: CanvasRenderingContext2D, building: Building): void {
    const kind = building.kind;
    const seed = building.id * 0.137;
    if (BUILDING_FLAG[kind] !== undefined) {
      drawBuildingFlag(ctx, kind, this.palettes[building.owner], (this.timeSec * FX.flagWaveHz + seed) * TAU);
    }
    if (kind === 'workshop') {
      ctx.fillStyle = FX.colors.chimney;
      for (let i = 0; i < FX.chimneyPuffs; i++) {
        const phase = cyclePhase(this.timeSec, FX.chimneyCycleSec, i / FX.chimneyPuffs + seed);
        ctx.globalAlpha = (1 - phase) * 0.7;
        ctx.beginPath();
        ctx.arc(
          WORKSHOP_CHIMNEY.x + Math.sin(phase * TAU + i * 1.7) * FX.chimneySwayPx * phase,
          WORKSHOP_CHIMNEY.y - phase * FX.chimneyRisePx,
          (0.5 + phase * 0.8) * FX.chimneyRadiusPx,
          0,
          TAU,
        );
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    } else if (kind === 'mine') {
      const glow = Math.sin(cyclePhase(this.timeSec, 1 / FX.mineSparkleHz, seed) * TAU);
      if (glow > 0.05) {
        ctx.globalAlpha = glow;
        ctx.fillStyle = P.cloth;
        sparkle(ctx, MINE_GOLD.x, MINE_GOLD.y, FX.mineSparklePx * glow);
        ctx.globalAlpha = 1;
      }
    }
  }

  /** Клубы дыма над повреждённым зданием: фаза — от времени симуляции (на паузе замирают). */
  private drawSmoke(
    ctx: CanvasRenderingContext2D,
    building: Building,
    left: number,
    top: number,
    width: number,
    zoom: number,
  ): void {
    const puffs = SPRITES.damageSmokePuffs;
    const originX = left + width * 0.5;
    const originY = top - BUILDING_RISE[building.kind] * 0.5 * zoom;
    ctx.fillStyle = SPRITES.damageSmokeColor;
    for (let i = 0; i < puffs; i++) {
      const phase = cyclePhase(this.timeSec, SPRITES.damageSmokeCycleSec, i / puffs + building.id * 0.137);
      ctx.globalAlpha = 1 - phase;
      ctx.beginPath();
      ctx.arc(
        originX + Math.sin(phase * TAU + i * 2.1) * SPRITES.damageSmokeSwayPx * zoom,
        originY - phase * SPRITES.damageSmokeRisePx * zoom,
        (0.5 + phase) * SPRITES.damageSmokeRadiusPx * zoom,
        0,
        TAU,
      );
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawFire(
    ctx: CanvasRenderingContext2D,
    building: Building,
    left: number,
    top: number,
    width: number,
    height: number,
    zoom: number,
  ): void {
    const spots = SPRITES.damageFireSpots;
    for (let i = 0; i < spots.length; i++) {
      const x = left + width * spots[i].x;
      const y = top + height * spots[i].y;
      const flicker =
        1 -
        SPRITES.damageFireFlicker *
          (0.5 + 0.5 * Math.sin((this.timeSec * SPRITES.damageFireHz + i * 0.37 + building.id * 0.21) * TAU));
      this.flame(ctx, x, y, SPRITES.damageFireOuterPx * zoom * flicker, SPRITES.damageFireOuter);
      this.flame(ctx, x, y, SPRITES.damageFireInnerPx * zoom * flicker, SPRITES.damageFireInner);
    }
  }

  private flame(ctx: CanvasRenderingContext2D, x: number, baseY: number, size: number, fill: string): void {
    ctx.beginPath();
    ctx.moveTo(x - size * 0.6, baseY);
    ctx.quadraticCurveTo(x - size * 0.75, baseY - size * 0.9, x, baseY - size * 1.7);
    ctx.quadraticCurveTo(x + size * 0.75, baseY - size * 0.9, x + size * 0.6, baseY);
    ctx.quadraticCurveTo(x, baseY + size * 0.35, x - size * 0.6, baseY);
    ctx.fillStyle = fill;
    ctx.fill();
  }

  /** Полосы прогресса стройки и HP — поверх юнитов и построек. */
  drawBars(ctx: CanvasRenderingContext2D): void {
    const camera = this.camera;
    if (!camera) return;
    const zoom = camera.currentZoom;
    const barHeight = RENDER.buildingHpBarHeightPx;
    for (let k = 0; k < this.count; k++) {
      const building = this.buildings[this.order[k]];
      const centerX = camera.screenX((building.col + building.cols / 2) * TILE);
      if (building.id === this.selectedId) {
        // Рамка выделения — поверх спрайтов, иначе её закрывает поднятая часть здания.
        ctx.lineWidth = SPRITES.buildingSelectionPx;
        ctx.strokeStyle = COLORS.selection;
        ctx.strokeRect(
          camera.screenX(building.col * TILE),
          camera.screenY(building.row * TILE),
          building.cols * TILE * zoom,
          building.rows * TILE * zoom,
        );
      }
      if (building.complete === false) {
        const ratio = constructionReveal(building.progressSec, BUILDINGS[building.kind].buildTimeSec ?? 1);
        const barWidth = Math.min(
          RENDER.constructionBarMaxWidthPx,
          building.cols * TILE * zoom * RENDER.constructionBarWidthRatio,
        );
        const x = centerX - barWidth / 2;
        const y =
          camera.screenY((building.row + building.rows) * TILE) -
          barHeight -
          RENDER.constructionBarInsetPx * zoom;
        ctx.fillStyle = COLORS.hpBar.background;
        ctx.fillRect(x - 1, y - 1, barWidth + 2, barHeight + 2);
        ctx.fillStyle = COLORS.vein;
        ctx.fillRect(x, y, barWidth * ratio, barHeight);
      }
      if (building.hp >= building.maxHp && building.id !== this.selectedId) continue;
      const ratio = Math.max(0, Math.min(1, building.hp / building.maxHp));
      const barWidth = RENDER.buildingHpBarWidthPx;
      const x = centerX - barWidth / 2;
      const y =
        camera.screenY(building.row * TILE - BUILDING_RISE[building.kind]) - RENDER.buildingHpBarOffsetPx;
      ctx.fillStyle = COLORS.hpBar.background;
      ctx.fillRect(x - 1, y - 1, barWidth + 2, barHeight + 2);
      ctx.fillStyle =
        ratio > RENDER.hpMediumRatio
          ? COLORS.hpBar.high
          : ratio > RENDER.hpLowRatio
            ? COLORS.hpBar.medium
            : COLORS.hpBar.low;
      ctx.fillRect(x, y, barWidth * ratio, barHeight);
    }
  }

  /** Призрак размещения: контур клеток (зелёный/красный) и полупрозрачный силуэт здания. */
  drawGhost(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    world: World,
    placement: PlacementPreview,
    pixelRatio: number,
  ): void {
    const stats = BUILDINGS[placement.kind];
    const valid =
      canPlaceBuilding(world, placement.kind, placement.col, placement.row) &&
      world.gold.player >= (stats.cost ?? 0);
    const zoom = camera.currentZoom;
    const sx = camera.screenX(placement.col * TILE);
    const sy = camera.screenY(placement.row * TILE);
    const sw = stats.cols * TILE * zoom;
    const sh = stats.rows * TILE * zoom;
    ctx.fillStyle = valid ? RENDER.placementValidFill : RENDER.placementInvalidFill;
    ctx.fillRect(sx, sy, sw, sh);
    ctx.globalAlpha = SPRITES.placementGhostAlpha;
    this.atlas.drawBuilding(ctx, atlasScaleFor(zoom, pixelRatio), placement.kind, 'player', sx, sy, zoom);
    if (BUILDING_FLAG[placement.kind] !== undefined) {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.scale(zoom, zoom);
      drawBuildingFlag(ctx, placement.kind, this.palettes.player, 0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2;
    ctx.strokeStyle = valid ? RENDER.placementValidStroke : RENDER.placementInvalidStroke;
    ctx.strokeRect(sx + 1, sy + 1, sw - 2, sh - 2);
  }
}
