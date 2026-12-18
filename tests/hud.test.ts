import { describe, expect, it } from 'vitest';
import { HUD, PRODUCTION, UNIT_ORDER } from '../src/game/constants';
import { computeHudLayout, selectionPanelHeight, selectionPanelMetrics } from '../src/game/hud';
import { createMap } from '../src/game/map';
import { createWorld, spawnUnit } from '../src/game/world';
import { hitHudButton, hitQueueSlot, hitRestartButton, hitSurrenderButton, isPointInHud } from '../src/input/hudHit';

describe('Раскладка и hit-test HUD', () => {
  const W = 1280;
  const HEIGHT = 720;
  const layout = computeHudLayout(W, HEIGHT);

  it('содержит 4 кнопки найма в порядке UNIT_ORDER и PRODUCTION.queueSize слотов очереди', () => {
    expect(layout.buttons.map((b) => b.unitType)).toEqual([...UNIT_ORDER]);
    expect(layout.queueSlots).toHaveLength(PRODUCTION.queueSize);
    expect(UNIT_ORDER).toEqual(['infantry', 'archer', 'cavalry', 'siege']);
  });

  it('все элементы внутри вьюпорта, кнопки не перекрываются', () => {
    const rects = [
      layout.goldPanel,
      layout.timerPanel,
      layout.recruitPanel,
      ...layout.buttons.map((b) => b.rect),
      ...layout.queueSlots,
    ];
    for (const r of rects) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(W);
      expect(r.y + r.height).toBeLessThanOrEqual(HEIGHT);
    }
    expect(layout.selectionPanel.x).toBeGreaterThanOrEqual(0);
    expect(layout.selectionPanel.x + layout.selectionPanel.width).toBeLessThanOrEqual(W);
    for (let i = 0; i < layout.buttons.length; i++) {
      for (let j = i + 1; j < layout.buttons.length; j++) {
        const a = layout.buttons[i].rect;
        const b = layout.buttons[j].rect;
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlap).toBe(false);
      }
    }
    for (let i = 0; i < layout.queueSlots.length; i++) {
      const slot = layout.queueSlots[i];
      expect(slot.y + slot.height).toBeLessThanOrEqual(layout.buttons[0].rect.y);
      expect(slot.x).toBeGreaterThanOrEqual(layout.recruitPanel.x);
      expect(slot.x + slot.width).toBeLessThanOrEqual(layout.recruitPanel.x + layout.recruitPanel.width);
    }
    expect(layout.goldPanel.width).toBe(HUD.goldPanelWidth);
    expect(layout.timerPanel.x + layout.timerPanel.width / 2).toBeCloseTo(W / 2, 0);
  });

  it('кнопка «Сдаться» и экран исхода расположены внутри вьюпорта и попадают в hit-test', () => {
    const s = layout.surrenderButton;
    expect(s.x + s.width).toBeLessThanOrEqual(W);
    expect(s.y).toBeGreaterThanOrEqual(0);
    expect(hitSurrenderButton(layout, s.x + s.width / 2, s.y + s.height / 2)).toBe(true);
    expect(hitSurrenderButton(layout, W / 2, HEIGHT / 2)).toBe(false);
    expect(isPointInHud(layout, s.x + 1, s.y + 1, 0)).toBe(true);

    const p = layout.outcomePanel;
    expect(p.x + p.width / 2).toBeCloseTo(W / 2, 0);
    expect(p.y + p.height / 2).toBeCloseTo(HEIGHT / 2, 0);
    const b = layout.restartButton;
    expect(b.x).toBeGreaterThanOrEqual(p.x);
    expect(b.y).toBeGreaterThanOrEqual(p.y);
    expect(b.x + b.width).toBeLessThanOrEqual(p.x + p.width);
    expect(b.y + b.height).toBeLessThanOrEqual(p.y + p.height);
    expect(hitRestartButton(layout, b.x + b.width / 2, b.y + b.height / 2)).toBe(true);
    expect(hitRestartButton(layout, p.x + 2, p.y + 2)).toBe(false);
    // Панель выделения не перекрывает кнопку «Сдаться».
    expect(layout.selectionPanel.y).toBeGreaterThanOrEqual(s.y + s.height);
  });

  it('hitHudButton/hitQueueSlot находят элемент по центру и null/ -1 мимо', () => {
    for (const button of layout.buttons) {
      const cx = button.rect.x + button.rect.width / 2;
      const cy = button.rect.y + button.rect.height / 2;
      expect(hitHudButton(layout, cx, cy)?.unitType).toBe(button.unitType);
    }
    expect(hitHudButton(layout, W / 2, 100)).toBeNull();

    for (let i = 0; i < layout.queueSlots.length; i++) {
      const slot = layout.queueSlots[i];
      expect(hitQueueSlot(layout, slot.x + slot.width / 2, slot.y + slot.height / 2)).toBe(i);
    }
    expect(hitQueueSlot(layout, W / 2, 100)).toBe(-1);
  });

  it('высота панели выделения зависит от живых выделенных юнитов', () => {
    const world = createWorld(createMap());
    expect(selectionPanelHeight(world, new Set())).toBe(0);
    expect(selectionPanelHeight(world, new Set([999]))).toBe(0);

    const a = spawnUnit(world, 'player', 'infantry', 20, 20);
    const b = spawnUnit(world, 'player', 'infantry', 21, 20);
    const c = spawnUnit(world, 'player', 'archer', 22, 20);
    const one = selectionPanelHeight(world, new Set([a.id]));
    const oneTypeTwo = selectionPanelHeight(world, new Set([a.id, b.id]));
    const twoTypes = selectionPanelHeight(world, new Set([a.id, c.id]));
    expect(one).toBeGreaterThan(0);
    expect(oneTypeTwo).toBe(one);
    expect(twoTypes).toBe(one + HUD.selectionLineHeightPx);

    b.hp = 0;
    const afterDeath = selectionPanelHeight(world, new Set([a.id, b.id]));
    expect(afterDeath).toBe(one);
    c.hp = 0;
    expect(selectionPanelHeight(world, new Set([c.id]))).toBe(0);
  });

  it('полоса HP в панели выделения не пересекает строки текста и вписывается в панель', () => {
    for (const typeCount of [1, 2, 3, 4]) {
      const m = selectionPanelMetrics(typeCount);
      const textBottom = m.linesTop + m.lines * HUD.selectionLineHeightPx;
      expect(m.lines).toBe(typeCount + 1);
      expect(m.barY).toBeGreaterThanOrEqual(textBottom);
      expect(m.barY + HUD.hpBarHeightPx).toBeLessThanOrEqual(m.height - HUD.panelPadding);
    }
    // Один юнит: две текстовые строки — состояние и число HP — и отдельная полоса под ними.
    const single = selectionPanelMetrics(1);
    expect(single.height).toBeGreaterThanOrEqual(
      HUD.panelPadding * 2 + HUD.selectionTitleHeightPx + 2 * HUD.selectionLineHeightPx + HUD.hpBarHeightPx,
    );
  });

  it('isPointInHud: панели блокируют клики, мёртвая зона под панелью выделения — нет', () => {
    const world = createWorld(createMap());
    const unit = spawnUnit(world, 'player', 'infantry', 20, 20);
    const center = (r: { x: number; y: number; width: number; height: number }) => ({
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
    });
    const gold = center(layout.goldPanel);
    expect(isPointInHud(layout, gold.x, gold.y, 0)).toBe(true);
    const timer = center(layout.timerPanel);
    expect(isPointInHud(layout, timer.x, timer.y, 0)).toBe(true);
    const recruit = center(layout.recruitPanel);
    expect(isPointInHud(layout, recruit.x, recruit.y, 0)).toBe(true);

    const selHeight = selectionPanelHeight(world, new Set([unit.id]));
    const selX = layout.selectionPanel.x + layout.selectionPanel.width / 2;
    const selTop = layout.selectionPanel.y + 10;
    const belowPanel = layout.selectionPanel.y + selHeight + 10;
    expect(isPointInHud(layout, selX, selTop, selHeight)).toBe(true);
    expect(isPointInHud(layout, selX, selTop, 0)).toBe(false);
    expect(isPointInHud(layout, selX, belowPanel, selHeight)).toBe(false);
    expect(isPointInHud(layout, W / 2, HEIGHT / 2, selHeight)).toBe(false);
  });
});
