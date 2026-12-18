import type { HudLayout } from '../game/hud';
import type { Command } from '../game/types';
import type { World } from '../game/world';
import { hitHudButton, hitQueueSlot, hitRestartButton, hitSurrenderButton } from './hudHit';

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

    if (world.outcome !== 'playing') {
      if (hitRestartButton(layout, x, y)) {
        e.preventDefault();
        this.onRestart();
      }
      return;
    }

    if (hitSurrenderButton(layout, x, y)) {
      e.preventDefault();
      this.emit({ type: 'surrender', player: 'player' });
      return;
    }
    const button = hitHudButton(layout, x, y);
    if (button) {
      e.preventDefault();
      this.emit({ type: 'recruit', player: 'player', unitType: button.unitType });
      return;
    }
    const slot = hitQueueSlot(layout, x, y);
    if (slot >= 0) {
      e.preventDefault();
      this.emit({ type: 'cancelRecruit', player: 'player', slotIndex: slot });
    }
  };
}
