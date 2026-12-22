import type { Camera } from '../camera/camera';
import { COLORS, RENDER, UNITS, WORLD } from '../game/constants';
import { isUnitVisibleTo, type FogGrid } from '../game/fog';
import type { Unit } from '../game/types';

/**
 * Отрисовка юнитов (спека §11): процедурные фигуры по типу, цвет команды,
 * белая обводка выделения, HP-бар при уроне или выделении.
 * Только чтение мира, без аллокаций на юнита за кадр. Враги в тумане не рисуются.
 */
export class UnitsLayer {
  draw(
    ctx: CanvasRenderingContext2D,
    camera: Camera,
    units: readonly Unit[],
    selectedIds: ReadonlySet<number>,
    fog: FogGrid,
  ): void {
    const visible = camera.visibleWorldRect();
    const zoom = camera.currentZoom;
    const tile = WORLD.tileSize;

    for (const unit of units) {
      if (!isUnitVisibleTo(fog, unit)) continue;
      const radiusWorld = UNITS[unit.type].radiusTiles * tile;
      if (
        unit.x + radiusWorld < visible.x ||
        unit.x - radiusWorld > visible.x + visible.width ||
        unit.y + radiusWorld < visible.y ||
        unit.y - radiusWorld > visible.y + visible.height
      ) {
        continue;
      }
      const sx = camera.screenX(unit.x);
      const sy = camera.screenY(unit.y);
      const radius = radiusWorld * zoom;
      const selected = selectedIds.has(unit.id);
      const color = COLORS.teams[unit.owner];

      ctx.beginPath();
      switch (unit.type) {
        case 'infantry':
          ctx.moveTo(sx, sy - radius);
          ctx.lineTo(sx + radius, sy);
          ctx.lineTo(sx, sy + radius);
          ctx.lineTo(sx - radius, sy);
          ctx.closePath();
          break;
        case 'archer':
          ctx.moveTo(sx, sy - radius);
          ctx.lineTo(sx + radius, sy + radius * 0.85);
          ctx.lineTo(sx - radius, sy + radius * 0.85);
          ctx.closePath();
          break;
        case 'cavalry':
          ctx.moveTo(sx - radius * 1.15, sy - radius * 0.7);
          ctx.lineTo(sx + radius * 1.3, sy);
          ctx.lineTo(sx - radius * 1.15, sy + radius * 0.7);
          ctx.lineTo(sx - radius * 0.5, sy);
          ctx.closePath();
          break;
        case 'siege':
          ctx.arc(sx, sy, radius * 0.8, 0, Math.PI * 2);
          ctx.rect(sx - radius * 0.15, sy - radius * 0.22, radius * 1.25, radius * 0.44);
          break;
        case 'builder':
          ctx.rect(sx - radius, sy - radius, radius * 2, radius * 2);
          break;
      }
      const flashing = unit.attackFlashTtl > 0;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = selected || flashing ? RENDER.unitOutlinePx : 1;
      ctx.strokeStyle = selected ? COLORS.selection : flashing ? COLORS.attackFlash : COLORS.unitOutline;
      ctx.stroke();

      if (unit.type === 'builder') {
        // «Молоток» строителя поверх корпуса.
        ctx.beginPath();
        ctx.moveTo(sx - radius * 0.7, sy + radius * 0.65);
        ctx.lineTo(sx + radius * 0.7, sy - radius * 0.65);
        ctx.lineWidth = Math.max(1, radius * 0.35);
        ctx.strokeStyle = COLORS.unitOutline;
        ctx.stroke();
        ctx.lineWidth = Math.max(0.5, radius * 0.18);
        ctx.strokeStyle = selected ? COLORS.selection : COLORS.vein;
        ctx.stroke();
      }

      if (selected || unit.hp < unit.maxHp) {
        const barWidth = RENDER.unitHpBarWidthPx;
        const barHeight = RENDER.unitHpBarHeightPx;
        const x = sx - barWidth / 2;
        const y = sy - radius - RENDER.unitHpBarOffsetPx;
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
    }
  }
}

