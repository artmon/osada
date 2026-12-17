import { COLORS, HUD, RENDER, UNITS } from '../game/constants';
import { selectionPanelHeight, selectionPanelMetrics, type HudLayout } from '../game/hud';
import { canQueueRecruit } from '../game/production';
import type { ScreenRect, Unit, UnitType } from '../game/types';
import type { World } from '../game/world';

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function drawPanel(ctx: CanvasRenderingContext2D, rect: ScreenRect, radius: number = HUD.panelRadius): void {
  roundRectPath(ctx, rect.x, rect.y, rect.width, rect.height, radius);
  ctx.fillStyle = HUD.panelBg;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = HUD.panelBorder;
  ctx.stroke();
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Силуэт юнита для кнопок найма и слотов очереди. */
export function drawUnitIcon(
  ctx: CanvasRenderingContext2D,
  type: UnitType,
  cx: number,
  cy: number,
  radius: number,
  fill: string,
  stroke: string,
): void {
  ctx.beginPath();
  switch (type) {
    case 'infantry':
      ctx.moveTo(cx, cy - radius);
      ctx.lineTo(cx + radius, cy);
      ctx.lineTo(cx, cy + radius);
      ctx.lineTo(cx - radius, cy);
      ctx.closePath();
      break;
    case 'archer':
      ctx.moveTo(cx, cy - radius);
      ctx.lineTo(cx + radius, cy + radius * 0.85);
      ctx.lineTo(cx - radius, cy + radius * 0.85);
      ctx.closePath();
      break;
    case 'cavalry':
      ctx.moveTo(cx - radius * 1.15, cy - radius * 0.7);
      ctx.lineTo(cx + radius * 1.3, cy);
      ctx.lineTo(cx - radius * 1.15, cy + radius * 0.7);
      ctx.lineTo(cx - radius * 0.5, cy);
      ctx.closePath();
      break;
    case 'siege':
      ctx.arc(cx, cy, radius * 0.8, 0, Math.PI * 2);
      ctx.rect(cx - radius * 0.15, cy - radius * 0.22, radius * 1.25, radius * 0.44);
      break;
  }
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

function hpColor(ratio: number): string {
  if (ratio > RENDER.hpMediumRatio) return COLORS.hpBar.high;
  if (ratio > RENDER.hpLowRatio) return COLORS.hpBar.medium;
  return COLORS.hpBar.low;
}

function unitStateText(unit: Unit): string {
  return unit.destination ? 'движется' : 'бездействует';
}

/** HUD этапа 3: золото и доход, таймер, найм, очередь, панель выделения, подсказка. */
export class HudLayer {
  draw(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    layout: HudLayout,
    world: World,
    selectedIds: ReadonlySet<number>,
  ): void {
    this.drawGold(ctx, layout.goldPanel, world);
    this.drawTimer(ctx, layout.timerPanel, world.timeSec);
    this.drawRecruitPanel(ctx, layout, world);
    this.drawHint(ctx, viewportWidth, layout);
    if (selectedIds.size > 0) this.drawSelectionPanel(ctx, layout.selectionPanel, world, selectedIds);
  }

  private drawGold(ctx: CanvasRenderingContext2D, rect: ScreenRect, world: World): void {
    drawPanel(ctx, rect);
    const cx = rect.x + 24;
    const cy = rect.y + rect.height / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 11, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.vein;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = COLORS.veinDark;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.strokeStyle = COLORS.veinDark;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HUD.text;
    ctx.font = `bold ${HUD.titleFontPx}px system-ui, sans-serif`;
    const gold = Math.floor(world.gold.player);
    ctx.fillText(`${gold}`, rect.x + 44, rect.y + 20);
    ctx.fillStyle = HUD.textMuted;
    ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
    ctx.fillText(`+${world.incomePerSec.player}/с`, rect.x + 44, rect.y + 39);
    // Иконка жилы-контроля справа в панели: число контролируемых жил.
    let controlled = 0;
    for (const vein of world.veins) if (vein.controller === 'player') controlled++;
    ctx.textAlign = 'right';
    ctx.fillStyle = HUD.textMuted;
    ctx.fillText(`жил: ${controlled}/${world.veins.length}`, rect.x + rect.width - 10, rect.y + 39);
  }

  private drawTimer(ctx: CanvasRenderingContext2D, rect: ScreenRect, timeSec: number): void {
    drawPanel(ctx, rect);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HUD.text;
    ctx.font = `bold ${HUD.timerFontPx}px ui-monospace, monospace`;
    ctx.fillText(formatTime(timeSec), rect.x + rect.width / 2, rect.y + rect.height / 2 + 1);
  }

  private drawRecruitPanel(ctx: CanvasRenderingContext2D, layout: HudLayout, world: World): void {
    drawPanel(ctx, layout.recruitPanel);
    const queue = world.queues.player;

    // Очередь из 5 слотов; слот 0 — текущий заказ с прогрессом.
    for (let i = 0; i < layout.queueSlots.length; i++) {
      const slot = layout.queueSlots[i];
      const orderType = i < queue.orders.length ? queue.orders[i] : null;
      roundRectPath(ctx, slot.x, slot.y, slot.width, slot.height, HUD.slotCornerRadius);
      ctx.fillStyle = orderType ? HUD.buttonBg : 'rgba(255, 255, 255, 0.04)';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = orderType ? HUD.buttonBorder : 'rgba(107, 91, 69, 0.3)';
      ctx.stroke();

      if (!orderType) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = HUD.textDisabled;
        ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
        ctx.fillText(`${i + 1}`, slot.x + slot.width / 2, slot.y + slot.height / 2);
        continue;
      }
      const iconCx = i === 0 ? slot.x + 18 : slot.x + slot.width / 2;
      const iconCy = i === 0 ? slot.y + slot.height / 2 - 3 : slot.y + slot.height / 2;
      drawUnitIcon(ctx, orderType, iconCx, iconCy, 9, COLORS.teams.player, HUD.text);

      if (i === 0) {
        const buildTime = UNITS[orderType].buildTimeSec;
        const progress = buildTime > 0 ? Math.min(1, queue.progressSec / buildTime) : 1;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = HUD.textMuted;
        ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
        ctx.fillText(queue.waitingForSlot ? 'пауза' : `${Math.round(progress * 100)}%`, slot.x + 32, slot.y + 11);
        ctx.fillText(`${UNITS[orderType].buildTimeSec}с`, slot.x + 32, slot.y + 24);
        const barX = slot.x + 4;
        const barY = slot.y + slot.height - 4;
        const barW = slot.width - 8;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
        ctx.fillRect(barX, barY - HUD.progressBarHeightPx, barW, HUD.progressBarHeightPx);
        ctx.fillStyle = queue.waitingForSlot ? COLORS.hpBar.medium : COLORS.vein;
        ctx.fillRect(barX, barY - HUD.progressBarHeightPx, barW * progress, HUD.progressBarHeightPx);
      }
    }

    // Кнопки найма 4 типов юнитов.
    for (const button of layout.buttons) {
      const r = button.rect;
      const stats = UNITS[button.unitType];
      const enabled = canQueueRecruit(world, 'player', button.unitType);
      roundRectPath(ctx, r.x, r.y, r.width, r.height, HUD.buttonCornerRadius);
      ctx.fillStyle = enabled ? HUD.buttonReadyBg : HUD.buttonDisabledBg;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = enabled ? HUD.buttonBorder : HUD.buttonDisabledBorder;
      ctx.stroke();

      const iconColor = enabled ? COLORS.teams.player : 'rgba(59, 130, 246, 0.35)';
      drawUnitIcon(ctx, button.unitType, r.x + 24, r.y + r.height / 2, HUD.iconSizePx, iconColor, enabled ? HUD.text : HUD.textDisabled);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = enabled ? HUD.text : HUD.textDisabled;
      ctx.font = `bold ${HUD.fontPx}px system-ui, sans-serif`;
      ctx.fillText(stats.shortName, r.x + 46, r.y + 20);

      ctx.fillStyle = enabled ? HUD.accent : HUD.textDisabled;
      ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
      const costText = `${stats.cost}`;
      ctx.fillText(costText, r.x + 46, r.y + 40);
      const costWidth = ctx.measureText(costText).width;
      ctx.fillStyle = HUD.textMuted;
      ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
      ctx.fillText(`зол. · ${stats.buildTimeSec}с`, r.x + 46 + costWidth + 5, r.y + 40);
    }
  }

  private drawHint(ctx: CanvasRenderingContext2D, viewportWidth: number, layout: HudLayout): void {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COLORS.hint;
    ctx.font = `${RENDER.hintFontPx}px system-ui, sans-serif`;
    const y = layout.timerPanel.y + layout.timerPanel.height + HUD.hintGap;
    ctx.fillText(
      'ЛКМ/рамка — выделение · ПКМ — идти · S — стоп · Esc — снять · Ctrl+A — все · Ctrl+1–9 / 1–9 — отряды · колесо и +/− — зум',
      viewportWidth / 2,
      y,
    );
  }

  private drawSelectionPanel(
    ctx: CanvasRenderingContext2D,
    rect: ScreenRect,
    world: World,
    selectedIds: ReadonlySet<number>,
  ): void {
    const selected: Unit[] = [];
    for (const unit of world.units) {
      if (unit.owner === 'player' && selectedIds.has(unit.id) && unit.hp > 0) selected.push(unit);
    }
    const panelHeight = selectionPanelHeight(world, selectedIds);
    if (selected.length === 0 || panelHeight === 0) return;

    const counts = new Map<UnitType, number>();
    for (const unit of selected) counts.set(unit.type, (counts.get(unit.type) ?? 0) + 1);
    const metrics = selectionPanelMetrics(counts.size);
    drawPanel(ctx, { x: rect.x, y: rect.y, width: rect.width, height: panelHeight });

    const left = rect.x + HUD.panelPadding;
    const right = rect.x + rect.width - HUD.panelPadding;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = HUD.text;
    ctx.font = `bold ${HUD.titleFontPx}px system-ui, sans-serif`;
    ctx.fillText(
      selected.length === 1 ? UNITS[selected[0].type].name : `Выделено: ${selected.length}`,
      left,
      rect.y + HUD.panelPadding,
    );

    let y = rect.y + metrics.linesTop;
    let hp = 0;
    let maxHp = 0;
    for (const unit of selected) {
      hp += unit.hp;
      maxHp += unit.maxHp;
    }

    if (selected.length === 1) {
      const unit = selected[0];
      ctx.textAlign = 'left';
      ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
      ctx.fillStyle = HUD.textMuted;
      ctx.fillText(`Состояние: ${unitStateText(unit)}`, left, y);
      y += HUD.selectionLineHeightPx;
      ctx.textAlign = 'right';
      ctx.fillStyle = HUD.text;
      ctx.fillText(`HP: ${Math.ceil(unit.hp)}/${unit.maxHp}`, right, y);
    } else {
      for (const [type, count] of counts) {
        ctx.textAlign = 'left';
        ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
        ctx.fillStyle = HUD.text;
        ctx.fillText(`${UNITS[type].name} × ${count}`, left, y);
        y += HUD.selectionLineHeightPx;
      }
      ctx.textAlign = 'right';
      ctx.fillStyle = HUD.text;
      ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
      ctx.fillText(`HP: ${Math.ceil(hp)}/${maxHp}`, right, y);
    }
    this.drawHpBar(ctx, left, rect.y + metrics.barY, right - left, hp, maxHp);
  }

  private drawHpBar(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    hp: number,
    maxHp: number,
  ): void {
    const ratio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 0;
    ctx.fillStyle = COLORS.hpBar.background;
    ctx.fillRect(x, y, width, HUD.hpBarHeightPx);
    ctx.fillStyle = hpColor(ratio);
    ctx.fillRect(x, y, width * ratio, HUD.hpBarHeightPx);
  }
}
