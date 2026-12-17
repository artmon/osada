/**
 * Состояние зажатых клавиш по event.code (латинские физические клавиши,
 * не зависят от раскладки — спека §10.2).
 */
export class Keyboard {
  private readonly pressed = new Set<string>();
  private readonly keyDownHandlers = new Set<(event: KeyboardEvent) => void>();

  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      this.pressed.add(e.code);
      // Стрелки/пробел не должны скроллить страницу.
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      for (const handler of this.keyDownHandlers) handler(e);
    });
    target.addEventListener('keyup', (e) => {
      this.pressed.delete(e.code);
    });
    target.addEventListener('blur', () => {
      this.pressed.clear();
    });
  }

  isDown(code: string): boolean {
    return this.pressed.has(code);
  }

  /** Подписка на нажатия (event.code); возвращает функцию отписки. */
  onKeyDown(handler: (event: KeyboardEvent) => void): () => void {
    this.keyDownHandlers.add(handler);
    return () => {
      this.keyDownHandlers.delete(handler);
    };
  }
}
