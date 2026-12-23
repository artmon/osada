import { buildingSelectionPanelMetrics, type HudButton, type HudLayout } from '../game/hud';
import type { Building, ScreenRect } from '../game/types';

function pointInRect(x: number, y: number, r: ScreenRect): boolean {
  return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

export function hitHudButton(layout: HudLayout, x: number, y: number): HudButton | undefined {
  for (const button of layout.buttons) {
    if (pointInRect(x, y, button.rect)) return button;
  }
  return undefined;
}

export function hitSurrenderButton(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.surrenderButton);
}

export function hitHelpButton(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.helpButton);
}

export function hitSoundButton(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.soundButton);
}

export function hitPauseButton(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.pauseButton);
}

export function hitMinimap(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.minimap);
}

export function hitRestartButton(layout: HudLayout, x: number, y: number): boolean {
  return pointInRect(x, y, layout.restartButton);
}

export function hitQueueSlot(layout: HudLayout, x: number, y: number): number {
  for (let i = 0; i < layout.queueSlots.length; i++) {
    if (pointInRect(x, y, layout.queueSlots[i])) return i;
  }
  return -1;
}

/**
 * Точка над любой видимой панелью HUD — клики по ней не должны выделять
 * или двигать юнитов. Высота панели выделения — фактическая (0, если не видна).
 */
export function isPointInHud(layout: HudLayout, x: number, y: number, selectionHeight: number): boolean {
  if (pointInRect(x, y, layout.goldPanel)) return true;
  if (pointInRect(x, y, layout.timerPanel)) return true;
  if (pointInRect(x, y, layout.surrenderButton)) return true;
  if (pointInRect(x, y, layout.helpButton)) return true;
  if (pointInRect(x, y, layout.soundButton)) return true;
  if (pointInRect(x, y, layout.pauseButton)) return true;
  if (pointInRect(x, y, layout.minimap)) return true;
  if (pointInRect(x, y, layout.recruitPanel)) return true;
  if (selectionHeight > 0) {
    const rect: ScreenRect = { ...layout.selectionPanel, height: selectionHeight };
    if (pointInRect(x, y, rect)) return true;
  }
  return false;
}

/** Попадание в кнопку «Снести» панели выбранной постройки. */
export function hitDemolishButton(
  layout: HudLayout,
  building: Building,
  selectionHeight: number,
  x: number,
  y: number,
): boolean {
  if (selectionHeight <= 0) return false;
  const rect: ScreenRect = { ...layout.selectionPanel, height: selectionHeight };
  const metrics = buildingSelectionPanelMetrics(rect, building);
  return metrics.demolishButton !== undefined && pointInRect(x, y, metrics.demolishButton);
}
