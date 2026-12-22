import { describe, expect, it } from 'vitest';
import { BUILDINGS, BUILD_ORDER, UNITS, UNIT_ORDER } from '../src/game/constants';
import { computeHudLayout } from '../src/game/hud';
import { hitHelpButton, isPointInHud } from '../src/input/hudHit';
import { createHelpTabs, type HelpTab } from '../src/ui/helpContent';

function tableRows(tab: HelpTab | undefined): (readonly string[])[] {
  return (tab?.sections ?? []).flatMap((section) =>
    section.blocks.flatMap((block) => (block.kind === 'table' ? [...block.rows] : [])),
  );
}

describe('Инструкция «Как играть»', () => {
  const tabs = createHelpTabs();

  it('есть начало, управление, юниты, постройки и стратегии, пустых разделов нет', () => {
    expect(tabs.map((tab) => tab.id)).toEqual(['start', 'controls', 'units', 'buildings', 'strategy']);
    for (const tab of tabs) {
      expect(tab.sections.length).toBeGreaterThan(0);
      for (const section of tab.sections) expect(section.blocks.length).toBeGreaterThan(0);
    }
  });

  it('таблицы ровные, в тексте нет undefined и NaN', () => {
    for (const tab of tabs) {
      for (const section of tab.sections) {
        for (const block of section.blocks) {
          if (block.kind !== 'table') continue;
          for (const row of block.rows) expect(row).toHaveLength(block.head.length);
        }
      }
    }
    expect(JSON.stringify(tabs)).not.toMatch(/undefined|NaN|null/);
  });

  it('все юниты и постройки описаны с ценами из баланса', () => {
    const units = tableRows(tabs.find((tab) => tab.id === 'units'));
    for (const type of UNIT_ORDER) {
      expect(units.find((row) => row[0] === UNITS[type].name)?.[1]).toBe(`${UNITS[type].cost}`);
    }
    const buildings = tableRows(tabs.find((tab) => tab.id === 'buildings'));
    for (const kind of BUILD_ORDER) {
      expect(buildings.find((row) => row[0] === BUILDINGS[kind].name)?.[1]).toBe(
        `${BUILDINGS[kind].cost}`,
      );
    }
  });

  it('кнопка на панели ловит щелчок и не пропускает его на карту', () => {
    const layout = computeHudLayout(1280, 720);
    const x = layout.helpButton.x + layout.helpButton.width / 2;
    const y = layout.helpButton.y + layout.helpButton.height / 2;
    expect(hitHelpButton(layout, x, y)).toBe(true);
    expect(isPointInHud(layout, x, y, 0)).toBe(true);
    expect(hitHelpButton(layout, layout.soundButton.x + 1, y)).toBe(false);
  });
});
