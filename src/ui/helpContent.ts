import {
  AI,
  BUILDINGS,
  BUILD_ORDER,
  COMBAT,
  DAMAGE_MULTIPLIERS,
  ECONOMY,
  PRODUCTION,
  SELECTION,
  UNITS,
  UNIT_ORDER,
} from '../game/constants';
import type { BuildableBuildingKind, UnitType } from '../game/types';

/** Блок инструкции: данные без DOM, отрисовку делает `help.ts`. */
export type HelpBlock =
  | { kind: 'text'; text: string }
  | { kind: 'steps'; items: readonly string[] }
  | { kind: 'list'; items: readonly string[] }
  | { kind: 'table'; head: readonly string[]; rows: readonly (readonly string[])[] };

export interface HelpSection {
  title: string;
  blocks: readonly HelpBlock[];
}

export interface HelpTab {
  id: string;
  label: string;
  sections: readonly HelpSection[];
}

const UNIT_ROLES: Record<UnitType, string> = {
  infantry: 'Дешёвая основа армии, держит строй и жилы',
  archer: 'Бьют издалека, но гибнут первыми',
  cavalry: 'Быстрая: ловит лучников и осадные орудия',
  siege: 'Ломает стены, башни и замок',
  builder: 'Строит здания, не воюет',
};

const BUILDING_ROLES: Record<BuildableBuildingKind, string> = {
  barracks: 'Нанимает пехоту и лучников',
  stable: 'Нанимает кавалерию',
  workshop: 'Нанимает осадные орудия',
  mine: `+${ECONOMY.veinIncomePerSec} золота/с, ставится только на жилу`,
};

const times = (attacker: UnitType, target: UnitType): string =>
  `×${DAMAGE_MULTIPLIERS[attacker][target]}`;

/** Текст инструкции. Все числа — из `constants.ts`, чтобы не расходиться с игрой. */
export function createHelpTabs(): readonly HelpTab[] {
  const tower = BUILDINGS.tower;
  const mine = BUILDINGS.mine;
  return [
    {
      id: 'start',
      label: 'С чего начать',
      sections: [
        {
          title: 'Цель',
          blocks: [
            {
              kind: 'text',
              text:
                'Вы — синие, ваш замок слева внизу. Противник — красные, справа вверху. ' +
                'Разрушьте замок противника раньше, чем он разрушит ваш.',
            },
          ],
        },
        {
          title: 'Первые минуты',
          blocks: [
            {
              kind: 'steps',
              items: [
                'Кнопками внизу закажите 2–3 пехотинцев.',
                'Обведите их мышью и отправьте вправо вверх от замка: там, ближе к реке, золотые жилы (жёлтые ромбы). ' +
                  'Сначала они скрыты туманом. ' +
                  `Пока отряд стоит рядом с жилой, она даёт +${ECONOMY.veinIncomePerSec} золота/с.`,
                `Наймите строителя и поставьте на жилу шахту за ${mine.cost}: доход останется, ` +
                  'даже когда отряд уйдёт.',
                'Оставьте пару пехотинцев у замка и продолжайте нанимать: противник скоро придёт.',
                'Постройте казармы, чтобы нанимать в двух местах сразу.',
                'Соберите армию с осадными орудиями и ведите её через мост к замку противника.',
              ],
            },
          ],
        },
        {
          title: 'Золото',
          blocks: [
            {
              kind: 'list',
              items: [
                `Замок приносит +${ECONOMY.castleIncomePerSec}/с, каждая ваша жила — ещё +${ECONOMY.veinIncomePerSec}/с.`,
                `Жила ваша, если ваш юнит стоит не дальше ${ECONOMY.veinControlRadiusTiles} клеток от неё, а врагов рядом нет.`,
                `В очереди до ${PRODUCTION.queueSize} заказов. Щелчок по заказу отменяет его и возвращает золото, кроме того, что уже готовится.`,
                `В армии не больше ${ECONOMY.armyLimit} юнитов, строители тоже считаются.`,
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'controls',
      label: 'Управление',
      sections: [
        {
          title: 'Отряды и приказы',
          blocks: [
            {
              kind: 'table',
              head: ['Действие', 'Как сделать'],
              rows: [
                ['Выделить юнита', 'Левый щелчок по нему'],
                ['Выделить группу', 'Зажать левую кнопку и обвести'],
                ['Добавить к выделению', 'Shift + щелчок или рамка'],
                ['Выделить всю армию', 'Ctrl + A (на Mac — Cmd + A)'],
                ['Снять выделение', 'Esc или правый щелчок'],
                ['Идти', 'Левый щелчок по земле'],
                ['Атаковать цель', 'Левый щелчок по врагу'],
                ['Идти и атаковать всех по пути', 'Q, затем левый щелчок'],
                ['Остановиться', 'Пробел'],
                ['Запомнить отряд', `Ctrl + 1–${SELECTION.groupCount}`],
                ['Выбрать отряд', `1–${SELECTION.groupCount}`],
              ],
            },
          ],
        },
        {
          title: 'Постройки',
          blocks: [
            {
              kind: 'table',
              head: ['Действие', 'Как сделать'],
              rows: [
                ['Построить', 'Выделить строителя → кнопка здания внизу → щелчок по карте'],
                ['Отменить размещение', 'Esc или правый щелчок'],
                ['Продолжить стройку', 'Выделить строителей и щёлкнуть по недостроенному зданию'],
                ['Нанять в здании', 'Щёлкнуть по зданию → кнопка юнита внизу'],
                ['Снести', 'Щёлкнуть по зданию → «Снести» справа. Золото не вернётся'],
              ],
            },
          ],
        },
        {
          title: 'Камера и игра',
          blocks: [
            {
              kind: 'table',
              head: ['Действие', 'Как сделать'],
              rows: [
                ['Двигать камеру', 'WASD, стрелки, край экрана или тянуть правой кнопкой'],
                ['Перейти к месту', 'Щелчок по миникарте'],
                ['Приблизить или отдалить', 'Колесо мыши, + и −'],
                ['Пауза', 'P'],
                ['Эта инструкция', 'H'],
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'units',
      label: 'Юниты',
      sections: [
        {
          title: 'Кто есть кто',
          blocks: [
            {
              kind: 'table',
              head: ['Юнит', 'Цена', 'Здоровье', 'Урон/с', 'Дальность', 'Скорость', 'Роль'],
              rows: UNIT_ORDER.map((type) => {
                const unit = UNITS[type];
                return [
                  unit.name,
                  `${unit.cost}`,
                  `${unit.hp}`,
                  unit.dps > 0 ? `${unit.dps}` : '—',
                  unit.attackRangeTiles > 0 ? `${unit.attackRangeTiles}` : '—',
                  `${unit.speedTilesPerSec}`,
                  UNIT_ROLES[type],
                ];
              }),
            },
          ],
        },
        {
          title: 'Кто кого бьёт',
          blocks: [
            {
              kind: 'list',
              items: [
                `Пехота сильна против кавалерии (${times('infantry', 'cavalry')}) и осадных орудий (${times('infantry', 'siege')}).`,
                `Лучники сильны против пехоты (${times('archer', 'infantry')}).`,
                `Кавалерия сильна против осадных орудий (${times('cavalry', 'siege')}) и лучников (${times('cavalry', 'archer')}).`,
                `Осадные орудия наносят зданиям ×${COMBAT.siegeBuildingMultiplier}, а бойцам всего ${times('siege', 'infantry')}.`,
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'buildings',
      label: 'Постройки',
      sections: [
        {
          title: 'Что можно построить',
          blocks: [
            {
              kind: 'table',
              head: ['Здание', 'Цена', 'Стройка', 'Здоровье', 'Зачем'],
              rows: BUILD_ORDER.map((kind) => {
                const building = BUILDINGS[kind];
                return [
                  building.name,
                  `${building.cost ?? 0}`,
                  `${building.buildTimeSec ?? 0} с`,
                  `${building.hp}`,
                  BUILDING_ROLES[kind],
                ];
              }),
            },
            {
              kind: 'list',
              items: [
                'У каждого здания своя очередь найма, все очереди идут одновременно.',
                'Два строителя строят вдвое быстрее одного.',
                'Недостроенное здание враг тоже может разрушить, поэтому прикрывайте строителей.',
              ],
            },
          ],
        },
        {
          title: 'Укрепления базы',
          blocks: [
            {
              kind: 'list',
              items: [
                `Башни сами стреляют на ${tower.attackRangeTiles ?? 0} клеток — дальше любого юнита.`,
                'Через целую стену не пройти: идите через проход или ломайте её осадными орудиями.',
              ],
            },
          ],
        },
      ],
    },
    {
      id: 'strategy',
      label: 'Стратегии',
      sections: [
        {
          title: 'Через экономику',
          blocks: [
            {
              kind: 'text',
              text:
                'Рано займите две-три жилы и поставьте на них шахты. ' +
                `Шахта стоит ${mine.cost} и окупается за ${(mine.cost ?? 0) / ECONOMY.veinIncomePerSec} с после постройки. ` +
                'Затем стройте казармы и мастерскую и давите числом. Слабое место — начало: держите пехоту у замка.',
            },
          ],
        },
        {
          title: 'Ранний набег',
          blocks: [
            {
              kind: 'text',
              text:
                'Несколько кавалеристов быстро добираются до чужих жил, прогоняют охрану и убивают строителей. ' +
                'Не задерживайтесь под башнями и уходите, если подошла пехота.',
            },
          ],
        },
        {
          title: 'Оборона и ответный удар',
          blocks: [
            {
              kind: 'text',
              text:
                `Противник обычно нападает, собрав от ${AI.waveMinArmy} бойцов. Встретьте их у своих башен: пехота впереди, лучники сзади. ` +
                'Отбив атаку, сразу идите вперёд, пока у него мало войск.',
            },
          ],
        },
        {
          title: 'Штурм замка',
          blocks: [
            {
              kind: 'steps',
              items: [
                'Соберите армию у моста: 12 и больше бойцов и хотя бы 2 осадных орудия.',
                'Ведите её через Q + щелчок, чтобы отряд отвечал на атаки по дороге.',
                'Прикажите осадным орудиям сломать башню, затем стену. Остальные прикрывают их.',
                'Когда путь открыт, направьте осадные орудия на замок.',
              ],
            },
          ],
        },
        {
          title: 'Частые ошибки',
          blocks: [
            {
              kind: 'list',
              items: [
                'Копить золото: пусть все очереди найма всегда работают.',
                'Вести армию обычным щелчком: на ходу бойцы не отвечают на атаки. Нужна Q.',
                'Посылать осадные орудия без охраны.',
                'Уводить всю армию и оставлять замок пустым.',
              ],
            },
          ],
        },
      ],
    },
  ];
}
