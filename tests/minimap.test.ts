import { describe, expect, it } from 'vitest';
import { WORLD } from '../src/game/constants';
import { computeHudLayout } from '../src/game/hud';
import { hitMinimap, isPointInHud } from '../src/input/hudHit';
import { minimapScreenToWorld } from '../src/input/minimap';

describe('Миникарта: hit-test и перевод в мировые координаты', () => {
  const W = 1280;
  const HEIGHT = 720;
  const layout = computeHudLayout(W, HEIGHT);
  const rect = layout.minimap;

  it('миникарта в нижнем левом углу, внутри вьюпорта и блокирует клики по миру', () => {
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y + rect.height).toBeLessThanOrEqual(HEIGHT);
    expect(rect.x + rect.width).toBeLessThan(W / 2);
    expect(rect.y).toBeGreaterThan(HEIGHT / 2);
    expect(hitMinimap(layout, rect.x + rect.width / 2, rect.y + rect.height / 2)).toBe(true);
    expect(hitMinimap(layout, W / 2, HEIGHT / 2)).toBe(false);
    expect(isPointInHud(layout, rect.x + 1, rect.y + 1, 0)).toBe(true);
    expect(isPointInHud(layout, rect.x + rect.width + 5, rect.y, 0)).toBe(false);
  });

  it('не перекрывает панель найма на 1280×720', () => {
    expect(rect.x + rect.width).toBeLessThan(layout.recruitPanel.x);
  });

  it('точка на миникарте линейно отображается в мир, края и выход за пределы ограничены', () => {
    const topLeft = minimapScreenToWorld(rect, rect.x, rect.y);
    expect(topLeft).toEqual({ x: 0, y: 0 });
    const bottomRight = minimapScreenToWorld(rect, rect.x + rect.width, rect.y + rect.height);
    expect(bottomRight).toEqual({ x: WORLD.width, y: WORLD.height });
    const center = minimapScreenToWorld(
      rect,
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    );
    expect(center.x).toBeCloseTo(WORLD.width / 2, 6);
    expect(center.y).toBeCloseTo(WORLD.height / 2, 6);
    // Перетаскивание за пределами миникарты упирается в край карты.
    expect(minimapScreenToWorld(rect, rect.x - 50, rect.y - 50)).toEqual({ x: 0, y: 0 });
    expect(minimapScreenToWorld(rect, rect.x + rect.width + 50, rect.y + rect.height + 50)).toEqual({
      x: WORLD.width,
      y: WORLD.height,
    });
  });
});

describe('HUD: кнопки звука и паузы', () => {
  const W = 1280;
  const HEIGHT = 720;
  const layout = computeHudLayout(W, HEIGHT);

  it('кнопки звука и паузы внутри вьюпорта, не перекрываются и доступны hit-test', () => {
    const buttons = [layout.helpButton, layout.soundButton, layout.pauseButton, layout.surrenderButton];
    for (const r of buttons) {
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(W);
      expect(r.y + r.height).toBeLessThanOrEqual(HEIGHT);
    }
    for (let i = 0; i < buttons.length; i++) {
      for (let j = i + 1; j < buttons.length; j++) {
        const a = buttons[i];
        const b = buttons[j];
        const overlap =
          a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlap).toBe(false);
      }
    }
    const soundCx = layout.soundButton.x + layout.soundButton.width / 2;
    const soundCy = layout.soundButton.y + layout.soundButton.height / 2;
    const pauseCx = layout.pauseButton.x + layout.pauseButton.width / 2;
    const pauseCy = layout.pauseButton.y + layout.pauseButton.height / 2;
    expect(isPointInHud(layout, soundCx, soundCy, 0)).toBe(true);
    expect(isPointInHud(layout, pauseCx, pauseCy, 0)).toBe(true);
    expect(hitMinimap(layout, soundCx, soundCy)).toBe(false);
  });
});

describe('HUD: узкие вьюпорты без перекрытий', () => {
  for (const [width, height] of [
    [1024, 768],
    [800, 600],
  ] as const) {
    it(`миникарта не перекрывает панель найма, кнопки не перекрывают таймер (${width}×${height})`, () => {
      const layout = computeHudLayout(width, height);
      const m = layout.minimap;
      const rp = layout.recruitPanel;
      const xOverlap = m.x < rp.x + rp.width && rp.x < m.x + m.width;
      const yOverlap = m.y < rp.y + rp.height && rp.y < m.y + m.height;
      expect(xOverlap && yOverlap).toBe(false);
      expect(m.x).toBeGreaterThanOrEqual(0);
      expect(m.y).toBeGreaterThanOrEqual(0);
      expect(m.y + m.height).toBeLessThanOrEqual(height);

      const topButtons = [layout.helpButton, layout.soundButton, layout.pauseButton, layout.surrenderButton];
      const t = layout.timerPanel;
      for (const b of topButtons) {
        const bx = b.x < t.x + t.width && t.x < b.x + b.width;
        const by = b.y < t.y + t.height && t.y < b.y + b.height;
        expect(bx && by).toBe(false);
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(width);
      }
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x + t.width).toBeLessThanOrEqual(width);
      const g = layout.goldPanel;
      const gx = g.x < t.x + t.width && t.x < g.x + g.width;
      const gy = g.y < t.y + t.height && t.y < g.y + g.height;
      expect(gx && gy).toBe(false);
    });
  }
});
