import type { Camera } from '../camera/camera';
import { COLORS, RENDER, SPRITES, WORLD } from '../game/constants';
import { isCellVisible, isUnitVisibleTo, type FogGrid } from '../game/fog';
import type { Building, Unit } from '../game/types';
import type { World } from '../game/world';
import type { DepthOccluders } from './depth';
import {
  accumulateFacingDx,
  atlasScaleFor,
  chooseUnitAnim,
  facingFromAccumulated,
  facingToward,
  sortIndicesByKey,
  unitFrameIndex,
  type Facing,
} from './sprites/unitAnimation';
import { UnitAtlas } from './sprites/unitAtlas';
import { UNIT_SPRITE_BOUNDS, type UnitAnim } from './sprites/unitSprites';

const TILE = WORLD.tileSize;
const TAU = Math.PI * 2;
/** Через сколько секунд симуляции забывается визуальное состояние пропавшего юнита. */
const VISUAL_TTL_SEC = 1;

/** Визуальное состояние юнита между кадрами: живёт только в рендере, на симуляцию не влияет. */
interface UnitVisual {
  x: number;
  y: number;
  facing: Facing;
  accumulatedDx: number;
  lastMoveSec: number;
  seenSec: number;
}

/**
 * Отрисовка юнитов (спека `.claude/grafika-i-animatsii.md` §3): спрайты из атласа,
 * анимация по состоянию, поворот влево/вправо, сортировка по Y, тень и кольцо
 * выделения у ног, HP-бар над головой, падение при гибели.
 * Только чтение мира; в кадре нет аллокаций на юнита (состояние заводится один раз
 * при появлении юнита). Враги в тумане не рисуются.
 */
export class UnitsLayer {
  /** Атлас общий с HUD: иконки найма — те же фигурки. */
  readonly atlas = new UnitAtlas();
  private readonly visuals = new Map<number, UnitVisual>();
  private order = new Int32Array(256);
  private sortKeys = new Float64Array(256);
  private lastTimeSec = -1;
  private lastSweepSec = 0;

  private readonly forgetStale = (visual: UnitVisual, id: number): void => {
    if (this.lastTimeSec - visual.seenSec > VISUAL_TTL_SEC) this.visuals.delete(id);
  };

  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    world: World,
    selectedIds: ReadonlySet<number>,
    fog: FogGrid,
    pixelRatio: number,
    occluders: DepthOccluders | undefined = undefined,
  ): void {
    const units = world.units;
    const time = world.timeSec;
    if (time < this.lastTimeSec) {
      // Новая партия: время симуляции пошло с нуля.
      this.visuals.clear();
      this.lastSweepSec = 0;
    }
    const stepped = time !== this.lastTimeSec;
    this.lastTimeSec = time;
    if (units.length > this.order.length) {
      const capacity = Math.max(units.length, this.order.length * 2);
      this.order = new Int32Array(capacity);
      this.sortKeys = new Float64Array(capacity);
    }

    const visible = camera.visibleWorldRect();
    const zoom = camera.currentZoom;
    const atlasScale = atlasScaleFor(zoom, pixelRatio);
    const footOffset = SPRITES.footOffsetPx;

    // Обновление визуального состояния всех юнитов и отбор видимых.
    let count = 0;
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      this.track(unit, stepped, time);
      this.sortKeys[i] = unit.y;
      if (!isUnitVisibleTo(fog, unit)) continue;
      const bounds = UNIT_SPRITE_BOUNDS[unit.type];
      const reach = Math.max(bounds.left, bounds.right);
      const footY = unit.y + footOffset;
      if (
        unit.x + reach < visible.x ||
        unit.x - reach > visible.x + visible.width ||
        footY + bounds.bottom < visible.y ||
        footY - bounds.top > visible.y + visible.height
      ) {
        continue;
      }
      this.order[count++] = i;
    }
    sortIndicesByKey(this.order, count, this.sortKeys);

    // Тени одним контуром: наложения не затемняются дважды.
    ctx.beginPath();
    for (let k = 0; k < count; k++) {
      const unit = units[this.order[k]];
      const rx = UNIT_SPRITE_BOUNDS[unit.type].shadowRx * zoom;
      const sx = camera.screenX(unit.x);
      const sy = camera.screenY(unit.y + footOffset);
      ctx.moveTo(sx + rx, sy);
      ctx.ellipse(sx, sy, rx, rx * 0.36, 0, 0, TAU);
    }
    ctx.fillStyle = SPRITES.shadow;
    ctx.fill();

    // Кольца выделения у ног.
    if (selectedIds.size > 0) {
      ctx.beginPath();
      for (let k = 0; k < count; k++) {
        const unit = units[this.order[k]];
        if (!selectedIds.has(unit.id)) continue;
        const rx = UNIT_SPRITE_BOUNDS[unit.type].shadowRx * SPRITES.selectionRingScale * zoom;
        const sx = camera.screenX(unit.x);
        const sy = camera.screenY(unit.y + footOffset);
        ctx.moveTo(sx + rx, sy);
        ctx.ellipse(sx, sy, rx, rx * 0.42, 0, 0, TAU);
      }
      ctx.lineWidth = SPRITES.selectionRingPx;
      ctx.strokeStyle = COLORS.selection;
      ctx.stroke();
    }

    this.drawDeaths(ctx, camera, world, fog, atlasScale, visible);

    // Фигурки: кто ниже на экране — тот поверх.
    for (let k = 0; k < count; k++) {
      const unit = units[this.order[k]];
      // Постройки, стоящие выше юнита, рисуются раньше него и оказываются позади.
      if (occluders) occluders.drawUpTo(ctx, unit.y);
      const visual = this.visuals.get(unit.id);
      if (!visual) continue;
      const anim = this.animOf(unit, visual, time);
      if (anim === 'build') {
        const site = findBuilding(world.buildings, unit.buildTargetId);
        if (site) visual.facing = facingToward(visual.facing, unit.x, (site.col + site.cols / 2) * TILE);
      }
      this.atlas.drawFrame(
        ctx,
        atlasScale,
        unit.type,
        unit.owner,
        anim,
        unitFrameIndex(anim, time, unit.id),
        camera.screenX(unit.x),
        camera.screenY(unit.y + footOffset),
        zoom,
        visual.facing < 0,
      );
    }

    if (occluders) occluders.flush(ctx);

    // HP-бары поверх всех фигурок.
    const barWidth = RENDER.unitHpBarWidthPx;
    const barHeight = RENDER.unitHpBarHeightPx;
    for (let k = 0; k < count; k++) {
      const unit = units[this.order[k]];
      if (!selectedIds.has(unit.id) && unit.hp >= unit.maxHp) continue;
      const x = camera.screenX(unit.x) - barWidth / 2;
      const y =
        camera.screenY(unit.y + footOffset) -
        UNIT_SPRITE_BOUNDS[unit.type].headTop * zoom -
        RENDER.unitHpBarOffsetPx;
      const ratio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));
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

    if (time - this.lastSweepSec > VISUAL_TTL_SEC) {
      this.lastSweepSec = time;
      this.visuals.forEach(this.forgetStale);
    }
  }

  /** Заводит/обновляет визуальное состояние: движение и направление взгляда. */
  private track(unit: Unit, stepped: boolean, time: number): void {
    let visual = this.visuals.get(unit.id);
    if (!visual) {
      visual = {
        x: unit.x,
        y: unit.y,
        facing: unit.owner === 'player' ? 1 : -1,
        accumulatedDx: 0,
        lastMoveSec: Number.NEGATIVE_INFINITY,
        seenSec: time,
      };
      this.visuals.set(unit.id, visual);
      return;
    }
    visual.seenSec = time;
    if (stepped) {
      const dx = unit.x - visual.x;
      const dy = unit.y - visual.y;
      if (Math.abs(dx) + Math.abs(dy) > SPRITES.moveEpsPx) {
        visual.lastMoveSec = time;
        visual.accumulatedDx = accumulateFacingDx(visual.accumulatedDx, dx);
        visual.facing = facingFromAccumulated(visual.facing, visual.accumulatedDx);
      }
      visual.x = unit.x;
      visual.y = unit.y;
    }
    // В бою фигурка смотрит на цель.
    if (unit.attackFlashTtl > 0) {
      visual.facing = facingToward(visual.facing, unit.x, unit.attackFlashX);
    }
  }

  private animOf(unit: Unit, visual: UnitVisual, time: number): UnitAnim {
    const moving = time - visual.lastMoveSec < SPRITES.walkHoldSec;
    return chooseUnitAnim(
      unit.type,
      moving,
      unit.attackFlashTtl > 0,
      unit.buildTargetId !== undefined && unit.destination === undefined,
    );
  }

  /** Гибель юнита: фигурка заваливается назад и тает, у ног — облачко пыли. */
  private drawDeaths(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    world: World,
    fog: FogGrid,
    atlasScale: number,
    visible: { x: number; y: number; width: number; height: number },
  ): void {
    if (world.fades.length === 0) return;
    const zoom = camera.currentZoom;
    for (const fade of world.fades) {
      const type = fade.unitType;
      if (type === undefined) continue;
      if (
        fade.owner !== fog.owner &&
        !isCellVisible(fog, Math.floor(fade.x / TILE), Math.floor(fade.y / TILE))
      ) {
        continue;
      }
      // Запас во все стороны: падающая фигурка уходит вбок на свою высоту.
      const bounds = UNIT_SPRITE_BOUNDS[type];
      const reach = Math.max(bounds.left, bounds.right, bounds.top);
      const footWorldY = fade.y + SPRITES.footOffsetPx;
      if (
        fade.x + reach < visible.x ||
        fade.x - reach > visible.x + visible.width ||
        footWorldY + reach < visible.y ||
        footWorldY - reach > visible.y + visible.height
      ) {
        continue;
      }
      const progress = 1 - Math.max(0, Math.min(1, fade.ttl / RENDER.deathFadeSec));
      const visual = fade.unitId === undefined ? undefined : this.visuals.get(fade.unitId);
      const facing: Facing = visual ? visual.facing : 1;
      const sx = camera.screenX(fade.x);
      const sy = camera.screenY(footWorldY);

      ctx.globalAlpha = 1 - progress;
      ctx.fillStyle = SPRITES.deathDustColor;
      ctx.beginPath();
      ctx.arc(sx, sy, SPRITES.deathDustRadiusPx * zoom * (0.4 + progress), 0, TAU);
      ctx.fill();

      ctx.save();
      ctx.globalAlpha = 1 - progress * progress;
      ctx.translate(sx, sy);
      ctx.rotate(-facing * SPRITES.deathFallAngle * Math.sin((progress * Math.PI) / 2));
      this.atlas.drawFrame(ctx, atlasScale, type, fade.owner, 'idle', 0, 0, 0, zoom, facing < 0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }
}

function findBuilding(buildings: readonly Building[], id: number | undefined): Building | undefined {
  if (id === undefined) return undefined;
  for (const building of buildings) {
    if (building.id === id) return building;
  }
  return undefined;
}
