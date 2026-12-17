/**
 * Состояние зажатых клавиш по event.code (латинские физические клавиши,
 * не зависят от раскладки — спека §10.2).
 */
export class Keyboard {
  private readonly pressed = new Set<string>();

  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      this.pressed.add(e.code);
      // Стрелки/пробел не должны скроллить страницу.
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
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
}
