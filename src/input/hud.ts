import { BUILDINGS } from '../game/constants';
import { findOwnAliveBuilding, type HudLayout } from '../game/hud';
import { canQueueRecruit } from '../game/production';
import type { BuildableBuildingKind, Command } from '../game/types';
import type { World } from '../game/world';
import {
  hitDemolishButton,
  hitHelpButton,
  hitHudButton,
  hitPauseButton,
  hitQueueSlot,
  hitRestartButton,
  hitSoundButton,
  hitSurrenderButton,
} from './hudHit';

export interface HudInputHooks {
  getSelectedBuildingId?: () => number | undefined;
  getSelectionHeight?: () => number;
  onBeginPlacement?: (kind: BuildableBuildingKind) => void;
  onOpenHelp?: () => void;
}

/**
 * Клики по HUD на том же canvas: кнопки найма ставят заказ в очередь,
 * клик по слоту очереди отменяет заказ (кроме текущего — это проверит мир),
 * «Сдаться» завершает партию, «Ещё раз» на экране исхода перезапускает мир.
 */
export class HudInput {
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly getLayout: () => HudLayout,
    private readonly getWorld: () => World,
    private readonly emit: (command: Command) => void,
    private readonly onRestart: () => void,
    private readonly onToggleSound: () => void = () => {},
    private readonly onTogglePause: () => void = () => {},
    private readonly playTick: () => void = () => {},
    private readonly hooks: HudInputHooks = {},
  ) {
    canvas.addEventListener('mousedown', this.onMouseDown);
  }

  destroy(): void {
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
  }

  private readonly onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const layout = this.getLayout();
    const world = this.getWorld();

    // Звук глобальный — кнопка работает и после окончания партии.
    if (hitSoundButton(layout, x, y)) {
      e.preventDefault();
      this.onToggleSound();
      this.playTick();
      return;
    }

    // Инструкция тоже доступна всегда, в том числе на экране исхода.
    if (hitHelpButton(layout, x, y)) {
      e.preventDefault();
      this.playTick();
      this.hooks.onOpenHelp?.();
      return;
    }

    if (world.outcome !== 'playing') {
      if (hitRestartButton(layout, x, y)) {
        e.preventDefault();
        this.onRestart();
      }
      return;
    }

    if (hitSurrenderButton(layout, x, y)) {
      e.preventDefault();
      this.playTick();
      this.emit({ type: 'surrender', player: 'player' });
      return;
    }
    if (hitPauseButton(layout, x, y)) {
      e.preventDefault();
      this.onTogglePause();
      this.playTick();
      return;
    }
    const button = hitHudButton(layout, x, y);
    if (button) {
      e.preventDefault();
      if (button.kind === 'recruit') {
        if (!canQueueRecruit(world, 'player', button.unitType, layout.buildingId)) return;
        this.playTick();
        this.emit({
          type: 'recruit',
          player: 'player',
          unitType: button.unitType,
          ...(layout.buildingId !== undefined ? { buildingId: layout.buildingId } : {}),
        });
        return;
      }
      const stats = BUILDINGS[button.buildingKind];
      if (world.gold.player < (stats.cost ?? 0)) return;
      this.playTick();
      this.hooks.onBeginPlacement?.(button.buildingKind);
      return;
    }
    const slot = hitQueueSlot(layout, x, y);
    if (slot >= 0) {
      e.preventDefault();
      this.playTick();
      this.emit({
        type: 'cancelRecruit',
        player: 'player',
        slotIndex: slot,
        ...(layout.buildingId !== undefined ? { buildingId: layout.buildingId } : {}),
      });
      return;
    }
    const selectedBuildingId = this.hooks.getSelectedBuildingId?.();
    const selectedBuilding = findOwnAliveBuilding(world, selectedBuildingId);
    const selectionHeight = this.hooks.getSelectionHeight?.() ?? 0;
    if (
      selectedBuilding &&
      hitDemolishButton(layout, selectedBuilding, selectionHeight, x, y)
    ) {
      e.preventDefault();
      this.playTick();
      this.emit({ type: 'demolish', player: 'player', buildingId: selectedBuilding.id });
    }
  };
}
