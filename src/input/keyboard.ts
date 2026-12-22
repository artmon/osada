const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

/**
 * Состояние зажатых клавиш по event.code (латинские физические клавиши,
 * не зависят от раскладки — спека §10.2).
 */
export class Keyboard {
  private readonly pressed = new Set<string>();
  private readonly modifiers = new Set<string>();
  private readonly keyDownHandlers = new Set<(event: KeyboardEvent) => void>();

  constructor(target: Window) {
    target.addEventListener('keydown', (e) => {
      this.pressed.add(e.code);
      if (MODIFIER_CODES.has(e.code)) this.modifiers.add(e.code);
      // Стрелки/пробел не должны скроллить страницу.
      if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      for (const handler of this.keyDownHandlers) handler(e);
    });
    target.addEventListener('keyup', (e) => {
      this.pressed.delete(e.code);
      this.modifiers.delete(e.code);
      // macOS не присылает keyup букв, пока зажат Cmd: после Cmd+A камера ехала бы сама.
      if (e.code === 'MetaLeft' || e.code === 'MetaRight') this.pressed.clear();
    });
    target.addEventListener('blur', () => {
      this.pressed.clear();
      this.modifiers.clear();
    });
  }

  isDown(code: string): boolean {
    return this.pressed.has(code);
  }

  /** Зажат Ctrl/Alt/Meta — камера не едет от WASD, чтобы не мешать Ctrl+A и отрядам. */
  get modifierHeld(): boolean {
    return this.modifiers.size > 0;
  }

  /** Подписка на нажатия (event.code); возвращает функцию отписки. */
  onKeyDown(handler: (event: KeyboardEvent) => void): () => void {
    this.keyDownHandlers.add(handler);
    return () => {
      this.keyDownHandlers.delete(handler);
    };
  }
}
