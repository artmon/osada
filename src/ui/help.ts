import './help.css';
import { createHelpTabs, type HelpBlock, type HelpTab } from './helpContent';

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function renderBlock(block: HelpBlock): HTMLElement {
  if (block.kind === 'text') return element('p', '', block.text);
  if (block.kind === 'table') {
    const table = element('table');
    const headRow = table.createTHead().insertRow();
    for (const cell of block.head) headRow.append(element('th', '', cell));
    const body = table.createTBody();
    for (const row of block.rows) {
      const line = body.insertRow();
      for (const cell of row) line.append(element('td', '', cell));
    }
    return table;
  }
  const list = element(block.kind === 'steps' ? 'ol' : 'ul');
  for (const item of block.items) list.append(element('li', '', item));
  return list;
}

/**
 * Окно «Как играть» поверх canvas. Модальный <dialog>: Esc закрывает, фокус внутри.
 * Пока окно открыто, нажатия не доходят до игры (Esc не снимает выделение, P не ставит паузу).
 */
export class HelpDialog {
  private readonly dialog = element('dialog', 'help');
  private readonly body = element('div', 'help__body');
  private readonly tabButtons: HTMLButtonElement[] = [];

  constructor(parent: HTMLElement) {
    const title = element('h2', 'help__title', 'Как играть');
    title.id = 'help-title';
    this.dialog.setAttribute('aria-labelledby', title.id);
    const close = element('button', 'help__close', 'Закрыть');
    close.type = 'button';
    close.addEventListener('click', () => this.close());
    const header = element('div', 'help__header');
    header.append(title, close);

    this.body.id = 'help-body';
    this.body.tabIndex = 0;
    this.body.setAttribute('role', 'tabpanel');
    const tabList = element('div', 'help__tabs');
    tabList.setAttribute('role', 'tablist');
    const tabs = createHelpTabs();
    for (const tab of tabs) {
      const button = element('button', 'help__tab', tab.label);
      button.type = 'button';
      button.id = `help-tab-${tab.id}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', this.body.id);
      button.addEventListener('click', () => this.showTab(tab, button));
      this.tabButtons.push(button);
      tabList.append(button);
    }
    this.showTab(tabs[0], this.tabButtons[0]);

    this.dialog.append(header, tabList, this.body);
    // Щелчок по затемнению вокруг окна приходит на сам <dialog>.
    this.dialog.addEventListener('mousedown', (e) => {
      if (e.target !== this.dialog) return;
      const r = this.dialog.getBoundingClientRect();
      const inside =
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) this.close();
    });
    parent.append(this.dialog);
    window.addEventListener('keydown', this.onKeyDown, { capture: true });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  open(): void {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.body.scrollTop = 0;
    this.body.focus();
  }

  close(): void {
    this.dialog.close();
  }

  private showTab(tab: HelpTab, active: HTMLButtonElement): void {
    for (const button of this.tabButtons) {
      button.setAttribute('aria-selected', String(button === active));
    }
    this.body.setAttribute('aria-labelledby', active.id);
    this.body.replaceChildren(
      ...tab.sections.map((section) => {
        const node = element('section');
        node.append(element('h3', '', section.title), ...section.blocks.map(renderBlock));
        return node;
      }),
    );
    this.body.scrollTop = 0;
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.dialog.open) return;
    e.stopPropagation();
    if (e.code === 'KeyH' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) this.close();
  };
}
