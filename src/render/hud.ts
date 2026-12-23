import { BUILDINGS, COLORS, ECONOMY, HUD, RENDER, UNITS } from '../game/constants';
import {
  buildingSelectionPanelMetrics,
  findOwnAliveBuilding,
  selectionPanelHeight,
  selectionPanelMetrics,
  type HudLayout,
} from '../game/hud';
import { canQueueRecruit } from '../game/production';
import type {
  BuildableBuildingKind,
  Building,
  ScreenRect,
  Unit,
  UnitType,
} from '../game/types';
import type { World } from '../game/world';
import type { BuildingAtlas } from './sprites/buildingAtlas';
import {
  BUILDING_RISE,
  buildingDesignHeight,
  buildingDesignWidth,
  drawBuildingFlag,
} from './sprites/buildingSprites';
import { teamPalette } from './sprites/primitives';
import type { UnitAtlas } from './sprites/unitAtlas';
import { UNIT_SPRITE_BOUNDS } from './sprites/unitSprites';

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
  const fill = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.height);
  fill.addColorStop(0, HUD.panelBgTop);
  fill.addColorStop(1, HUD.panelBgBottom);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = HUD.panelBorder;
  ctx.stroke();
  roundRectPath(ctx, rect.x + 2, rect.y + 2, rect.width - 4, rect.height - 4, Math.max(0, radius - 2));
  ctx.lineWidth = 1;
  ctx.strokeStyle = HUD.panelInnerBorder;
  ctx.stroke();
}

type ButtonState = 'normal' | 'ready' | 'active' | 'disabled';

const BUTTON_FILL: Record<ButtonState, readonly [string, string]> = {
  normal: HUD.buttonBg,
  ready: HUD.buttonReadyBg,
  active: HUD.buttonActiveBg,
  disabled: HUD.buttonDisabledBg,
};

/** Кнопка «дерево»: градиент по состоянию, тёмная рамка, блик по верхней кромке. */
function drawButton(
  ctx: CanvasRenderingContext2D,
  rect: ScreenRect,
  state: ButtonState,
  radius: number = HUD.buttonCornerRadius,
): void {
  roundRectPath(ctx, rect.x, rect.y, rect.width, rect.height, radius);
  const colors = BUTTON_FILL[state];
  const fill = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.height);
  fill.addColorStop(0, colors[0]);
  fill.addColorStop(1, colors[1]);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = state === 'active' ? HUD.accent : state === 'disabled' ? HUD.buttonDisabledBorder : HUD.buttonBorder;
  ctx.stroke();
  if (state === 'disabled') return;
  ctx.beginPath();
  ctx.moveTo(rect.x + radius, rect.y + 1.5);
  ctx.lineTo(rect.x + rect.width - radius, rect.y + 1.5);
  ctx.lineWidth = 1;
  ctx.strokeStyle = HUD.buttonHighlight;
  ctx.stroke();
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function hpColor(ratio: number): string {
  if (ratio > RENDER.hpMediumRatio) return COLORS.hpBar.high;
  if (ratio > RENDER.hpLowRatio) return COLORS.hpBar.medium;
  return COLORS.hpBar.low;
}

function unitStateText(unit: Unit): string {
  if (unit.buildTargetId !== undefined) return 'строит';
  if (unit.attackTargetId !== undefined || unit.autoTargetId !== undefined) return 'атакует';
  if (unit.destination !== undefined) return 'движется';
  return 'бездействует';
}

function buildingStatusText(building: Building): string {
  if (building.complete === false) {
    const total = BUILDINGS[building.kind].buildTimeSec ?? 1;
    const percent = Math.max(0, Math.min(100, Math.floor(((building.progressSec ?? 0) / total) * 100)));
    return `Строится ${percent}%`;
  }
  if (building.kind === 'mine') return `Добыча +${ECONOMY.veinIncomePerSec}/с`;
  return 'Готово';
}

/** HUD: золото и доход, таймер, найм/постройки, очередь, выделение, сдача и исход. */
export class HudLayer {
  /** Ступень атласа текущего кадра — та же, что у юнитов на карте: лишний лист не строится. */
  private atlasScale = 1;
  private readonly playerPalette = teamPalette(COLORS.teams.player);

  /** Иконки берутся из тех же атласов, что и фигурки на карте. */
  constructor(
    private readonly unitAtlas: UnitAtlas,
    private readonly buildingAtlas: BuildingAtlas,
  ) {}

  /** Фигурка юнита (кадр «стоит»), вписанная в квадрат `box` с центром (cx, cy). */
  private drawUnitIcon(
    ctx: CanvasRenderingContext2D,
    type: UnitType,
    cx: number,
    cy: number,
    box: number,
    enabled: boolean,
  ): void {
    const bounds = UNIT_SPRITE_BOUNDS[type];
    const width = bounds.left + bounds.right;
    const height = bounds.top + bounds.bottom;
    const k = Math.min(box / width, box / height);
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = enabled ? 1 : HUD.iconDisabledAlpha;
    this.unitAtlas.drawFrame(
      ctx,
      this.atlasScale,
      type,
      'player',
      'idle',
      0,
      cx - ((bounds.right - bounds.left) / 2) * k,
      cy - ((bounds.bottom - bounds.top) / 2) * k,
      k,
      false,
    );
    ctx.globalAlpha = 1;
  }

  /** Спрайт постройки с флагом, вписанный в квадрат `box` с центром (cx, cy). */
  private drawBuildingIcon(
    ctx: CanvasRenderingContext2D,
    kind: BuildableBuildingKind,
    cx: number,
    cy: number,
    box: number,
    enabled: boolean,
  ): void {
    const width = buildingDesignWidth(kind);
    const rise = BUILDING_RISE[kind];
    const height = buildingDesignHeight(kind) + rise;
    const k = Math.min(box / width, box / height);
    const left = cx - (width * k) / 2;
    const top = cy - (height * k) / 2 + rise * k;
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = enabled ? 1 : HUD.iconDisabledAlpha;
    this.buildingAtlas.drawBuilding(ctx, this.atlasScale, kind, 'player', left, top, k);
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(k, k);
    drawBuildingFlag(ctx, kind, this.playerPalette, 0);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    viewportHeight: number,
    layout: HudLayout,
    world: World,
    selectedIds: ReadonlySet<number>,
    selectedBuildingId: number | undefined,
    attackMoveMode: boolean,
    paused = false,
    muted = false,
    atlasScale = 1,
  ): void {
    this.atlasScale = atlasScale;
    this.drawGold(ctx, layout.goldPanel, world);
    this.drawTimer(ctx, layout.timerPanel, world.timeSec);
    this.drawRecruitPanel(ctx, layout, world);
    this.drawTopButton(ctx, layout.surrenderButton, 'Сдаться', false);
    this.drawTopButton(ctx, layout.helpButton, 'Как играть', false);
    this.drawTopButton(ctx, layout.soundButton, muted ? 'Звук: выкл' : 'Звук: вкл', muted);
    this.drawTopButton(ctx, layout.pauseButton, paused ? 'Продолжить' : 'Пауза', paused);
    this.drawHint(ctx, layout, attackMoveMode);
    if (paused && world.outcome === 'playing') this.drawPaused(ctx, viewportWidth, viewportHeight);
    if (selectedIds.size > 0 || selectedBuildingId !== undefined) {
      this.drawSelectionPanel(ctx, layout.selectionPanel, world, selectedIds, selectedBuildingId);
    }
    if (world.outcome !== 'playing') {
      this.drawOutcome(ctx, viewportWidth, viewportHeight, layout, world);
    }
  }

  private drawTopButton(
    ctx: CanvasRenderingContext2D,
    rect: ScreenRect,
    label: string,
    active: boolean,
  ): void {
    drawButton(ctx, rect, active ? 'active' : 'normal');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HUD.text;
    ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
    ctx.fillText(label, rect.x + rect.width / 2, rect.y + rect.height / 2 + 1);
  }

  private drawPaused(ctx: CanvasRenderingContext2D, viewportWidth: number, viewportHeight: number): void {
    const width = HUD.outcomePanelWidth;
    const height = HUD.outcomeButtonHeight + HUD.panelPadding * 2;
    const rect: ScreenRect = {
      x: Math.round((viewportWidth - width) / 2),
      y: Math.round(viewportHeight * 0.28 - height / 2),
      width,
      height,
    };
    drawPanel(ctx, rect);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HUD.accent;
    ctx.font = `bold ${HUD.titleFontPx}px system-ui, sans-serif`;
    ctx.fillText('Пауза · P — продолжить', rect.x + rect.width / 2, rect.y + rect.height / 2 + 1);
  }

  private drawOutcome(
    ctx: CanvasRenderingContext2D,
    viewportWidth: number,
    viewportHeight: number,
    layout: HudLayout,
    world: World,
  ): void {
    ctx.fillStyle = HUD.overlay;
    ctx.fillRect(0, 0, viewportWidth, viewportHeight);
    const panel = layout.outcomePanel;
    drawPanel(ctx, panel);

    const victory = world.outcome === 'victory';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = victory ? COLORS.hpBar.high : COLORS.hpBar.low;
    ctx.font = `bold ${HUD.outcomeTitleFontPx}px system-ui, sans-serif`;
    const titleY = panel.y + HUD.panelPadding;
    const title = victory ? 'Победа' : world.outcome === 'draw' ? 'Ничья' : 'Поражение';
    ctx.fillText(title, panel.x + panel.width / 2, titleY);

    const left = panel.x + HUD.panelPadding * 2;
    const right = panel.x + panel.width - HUD.panelPadding * 2;
    let y = titleY + HUD.outcomeTitleFontPx + HUD.outcomeButtonGap;
    ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
    y = this.drawOutcomeStat(
      ctx,
      left,
      right,
      y,
      'Время партии',
      formatTime(world.outcomeAtSec ?? world.timeSec),
    );
    y = this.drawOutcomeStat(ctx, left, right, y, 'Произведено юнитов', `${world.stats.player.produced}`);
    y = this.drawOutcomeStat(ctx, left, right, y, 'Потеряно юнитов', `${world.stats.player.lost}`);
    this.drawOutcomeStat(ctx, left, right, y, 'Потрачено золота', `${world.stats.player.goldSpent}`);

    const button = layout.restartButton;
    drawButton(ctx, button, 'ready');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = HUD.text;
    ctx.font = `bold ${HUD.titleFontPx}px system-ui, sans-serif`;
    ctx.fillText('Ещё раз', button.x + button.width / 2, button.y + button.height / 2 + 1);
  }

  private drawOutcomeStat(
    ctx: CanvasRenderingContext2D,
    left: number,
    right: number,
    y: number,
    label: string,
    value: string,
  ): number {
    ctx.textAlign = 'left';
    ctx.fillStyle = HUD.textMuted;
    ctx.fillText(label, left, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = HUD.text;
    ctx.fillText(value, right, y);
    return y + HUD.selectionLineHeightPx;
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
    const selectedBuilding =
      layout.buildingId !== undefined ? findOwnAliveBuilding(world, layout.buildingId) : undefined;
    const queue = layout.buildingId === undefined ? world.queues.player : selectedBuilding?.queue;

    if (layout.queueSlots.length > 0 && queue) {
      // Очередь из 5 слотов; слот 0 — текущий заказ с прогрессом.
      for (let i = 0; i < layout.queueSlots.length; i++) {
        const slot = layout.queueSlots[i];
        const orderType = i < queue.orders.length ? queue.orders[i] : undefined;
        if (orderType) {
          drawButton(ctx, slot, 'normal', HUD.slotCornerRadius);
        } else {
          roundRectPath(ctx, slot.x, slot.y, slot.width, slot.height, HUD.slotCornerRadius);
          ctx.fillStyle = HUD.slotEmptyBg;
          ctx.fill();
          ctx.lineWidth = 1;
          ctx.strokeStyle = HUD.slotEmptyBorder;
          ctx.stroke();
        }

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
        this.drawUnitIcon(ctx, orderType, iconCx, iconCy, HUD.queueIconBoxPx, true);

        if (i === 0) {
          const buildTime = UNITS[orderType].buildTimeSec;
          const progress = buildTime > 0 ? Math.min(1, queue.progressSec / buildTime) : 1;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = HUD.textMuted;
          ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
          ctx.fillText(queue.waitingForSlot ? 'пауза' : `${Math.round(progress * 100)}%`, slot.x + 32, slot.y + 11);
          ctx.fillText(`${buildTime}с`, slot.x + 32, slot.y + 24);
          const barX = slot.x + 4;
          const barY = slot.y + slot.height - 4;
          const barW = slot.width - 8;
          ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
          ctx.fillRect(barX, barY - HUD.progressBarHeightPx, barW, HUD.progressBarHeightPx);
          ctx.fillStyle = queue.waitingForSlot ? COLORS.hpBar.medium : COLORS.vein;
          ctx.fillRect(barX, barY - HUD.progressBarHeightPx, barW * progress, HUD.progressBarHeightPx);
        }
      }
    } else if (layout.queueSlots.length === 0) {
      // Вместо слотов очереди — подсказка или статус незавершённой постройки.
      const area = layout.queueArea;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = HUD.textMuted;
      ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
      const isBuild = layout.buttons.length > 0 && layout.buttons[0].kind === 'build';
      const text = isBuild
        ? 'ЛКМ по карте — поставить · ПКМ/Esc — отмена'
        : selectedBuilding
          ? buildingStatusText(selectedBuilding)
          : '';
      if (text) ctx.fillText(text, area.x + area.width / 2, area.y + area.height / 2);
    }

    for (const button of layout.buttons) {
      const r = button.rect;
      if (button.kind === 'recruit') {
        const stats = UNITS[button.unitType];
        const enabled = canQueueRecruit(world, 'player', button.unitType, layout.buildingId);
        drawButton(ctx, r, enabled ? 'ready' : 'disabled');

        this.drawUnitIcon(ctx, button.unitType, r.x + 24, r.y + r.height / 2, HUD.iconBoxPx, enabled);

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
        continue;
      }

      const stats = BUILDINGS[button.buildingKind];
      const enabled = world.gold.player >= (stats.cost ?? 0);
      drawButton(ctx, r, enabled ? 'ready' : 'disabled');

      this.drawBuildingIcon(ctx, button.buildingKind, r.x + 24, r.y + r.height / 2, HUD.iconBoxPx, enabled);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = enabled ? HUD.text : HUD.textDisabled;
      ctx.font = `bold ${HUD.fontPx}px system-ui, sans-serif`;
      ctx.fillText(stats.name, r.x + 46, r.y + 20);

      ctx.fillStyle = enabled ? HUD.accent : HUD.textDisabled;
      ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
      const costText = `${stats.cost ?? 0}`;
      ctx.fillText(costText, r.x + 46, r.y + 40);
      const costWidth = ctx.measureText(costText).width;
      ctx.fillStyle = HUD.textMuted;
      ctx.font = `${HUD.smallFontPx}px system-ui, sans-serif`;
      ctx.fillText(`зол. · ${stats.buildTimeSec ?? 0}с`, r.x + 46 + costWidth + 5, r.y + 40);
    }
  }

  private drawHint(ctx: CanvasRenderingContext2D, layout: HudLayout, attackMoveMode: boolean): void {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = attackMoveMode ? HUD.accent : COLORS.hint;
    ctx.font = `${RENDER.hintFontPx}px system-ui, sans-serif`;
    const x = HUD.sideMargin;
    const y = layout.goldPanel.y + layout.goldPanel.height + HUD.hintGap;
    if (attackMoveMode) {
      ctx.fillText('Атака-движение: укажите точку (ЛКМ) · Esc — отмена', x, y);
      return;
    }
    ctx.fillText('ЛКМ — выделить / приказ · ПКМ — снять выделение', x, y);
    const lineStep = RENDER.hintFontPx + HUD.hintGap;
    ctx.fillText(
      'ПКМ с зажатием — таскать карту · Q+ЛКМ — атака-движение · Space — стоп',
      x,
      y + lineStep,
    );
    ctx.fillText(
      'Строитель: выделите и выберите постройку; ЛКМ по своей стройке — продолжить',
      x,
      y + lineStep * 2,
    );
    ctx.fillText(
      'WASD / стрелки — камера · Ctrl+A — все · Ctrl+1–9 — отряды · колесо — зум',
      x,
      y + lineStep * 3,
    );
  }

  private drawSelectionPanel(
    ctx: CanvasRenderingContext2D,
    rect: ScreenRect,
    world: World,
    selectedIds: ReadonlySet<number>,
    selectedBuildingId: number | undefined,
  ): void {
    const building = findOwnAliveBuilding(world, selectedBuildingId);
    if (building) {
      this.drawBuildingPanel(ctx, rect, building);
      return;
    }

    const selected: Unit[] = [];
    for (const unit of world.units) {
      if (unit.owner === 'player' && selectedIds.has(unit.id) && unit.hp > 0) selected.push(unit);
    }
    const panelHeight = selectionPanelHeight(world, selectedIds, selectedBuildingId);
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

  private drawBuildingPanel(
    ctx: CanvasRenderingContext2D,
    rect: ScreenRect,
    building: Building,
  ): void {
    const metrics = buildingSelectionPanelMetrics(rect, building);
    drawPanel(ctx, { x: rect.x, y: rect.y, width: rect.width, height: metrics.height });
    const left = rect.x + HUD.panelPadding;
    const right = rect.x + rect.width - HUD.panelPadding;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = HUD.text;
    ctx.font = `bold ${HUD.titleFontPx}px system-ui, sans-serif`;
    ctx.fillText(BUILDINGS[building.kind].name, left, rect.y + HUD.panelPadding);

    ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
    ctx.fillStyle = HUD.textMuted;
    ctx.fillText(buildingStatusText(building), left, rect.y + metrics.statusOffsetY);

    ctx.textAlign = 'right';
    ctx.fillStyle = HUD.text;
    ctx.fillText(`HP: ${Math.ceil(building.hp)}/${building.maxHp}`, right, rect.y + metrics.hpOffsetY);

    this.drawHpBar(
      ctx,
      left,
      rect.y + metrics.barOffsetY,
      right - left,
      building.hp,
      building.maxHp,
    );

    if (metrics.demolishButton) {
      const b = metrics.demolishButton;
      drawButton(ctx, b, 'normal');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = HUD.text;
      ctx.font = `${HUD.fontPx}px system-ui, sans-serif`;
      ctx.fillText('Снести', b.x + b.width / 2, b.y + b.height / 2 + 1);
    }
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
