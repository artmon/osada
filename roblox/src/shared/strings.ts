// Строки интерфейса Roblox-версии на двух языках (спека .claude/roblox-port.md §6.6).
// Чистый модуль: тест следит, что наборы ключей у языков совпадают. Числа — из constants.ts.

import { BUILDINGS, COMBAT, ECONOMY, PRODUCTION, PVP, SELECTION, UNITS } from 'game/constants';
import type { BuildingKind, UnitType } from 'game/types';
import type { UnitStateKey } from './hudModel';
import { TOUCH } from './touchModel';

export type Locale = 'ru' | 'en';

export interface HelpSection {
  title: string;
  lines: string[];
}

/** Сообщения в меню: почему игрок вернулся (коды — `NOTICE` в протоколе). */
export type NoticeKey = 'noShow' | 'matchLost' | 'teleportFailed' | 'queueFailed';

export interface Strings {
  title: string;
  subtitle: string;
  menuSolo: string;
  menuPvp: string;
  searching: string;
  transferring: string;
  waitingOpponent: string;
  returning: string;
  pauseTitle: string;
  pauseLeft: string;
  notices: Record<NoticeKey, string>;
  menuBoard: string;
  /** Слова для строки профиля и экрана итога: числа подставляет `shared/ratingText.ts`. */
  rating: string;
  pvpRecord: string;
  soloRecord: string;
  ratingPairLimit: string;
  ratingPending: string;
  boardLoading: string;
  boardEmpty: string;
  boardFailed: string;
  boardYou: string;
  boardUnranked: string;
  boardPlayer: string;
  cancel: string;
  draw: string;
  surrenderQuestionPvp: string;
  menuHelp: string;
  connecting: string;
  gold: string;
  perSec: string;
  veins: string;
  army: string;
  surrender: string;
  surrenderQuestion: string;
  yes: string;
  no: string;
  close: string;
  victory: string;
  defeat: string;
  serverError: string;
  statTime: string;
  statProduced: string;
  statLost: string;
  statSpent: string;
  again: string;
  toMenu: string;
  demolish: string;
  queueEmpty: string;
  queuePaused: string;
  underConstruction: string;
  buildingReady: string;
  mineIncome: string;
  unitStates: Record<UnitStateKey, string>;
  notReady: string;
  hintDefault: string;
  hintAttackMove: string;
  hintPlacement: string;
  hintBuilding: string;
  hintTouchDefault: string;
  hintTouchAttackMove: string;
  hintTouchPlacement: string;
  hintTouchBuilding: string;
  touchAttack: string;
  touchStop: string;
  touchDeselect: string;
  touchAll: string;
  touchPlace: string;
  touchCancel: string;
  goldShort: string;
  secShort: string;
  hp: string;
  unitNames: Record<UnitType, string>;
  buildingNames: Record<BuildingKind, string>;
  help: HelpSection[];
}

const queueSize = PRODUCTION.queueSize;
const groups = SELECTION.groupCount;
const mine = BUILDINGS.mine;
const limitMin = PVP.matchLimitSec / 60;
const graceSec = PVP.reconnectGraceSec;

const RU: Strings = {
  title: 'ОСАДА',
  subtitle: 'Разрушьте замок противника раньше, чем он разрушит ваш',
  menuSolo: 'Играть против ИИ',
  menuPvp: 'Найти соперника',
  searching: 'Поиск соперника…',
  transferring: 'Соперник найден. Переход на сервер матча…',
  waitingOpponent: 'Ожидание соперника…',
  returning: 'Возврат в меню…',
  pauseTitle: 'Соперник отключился',
  pauseLeft: 'Ждём его возвращения:',
  notices: {
    noShow: 'Соперник не подключился — матч отменён.',
    matchLost: 'Матч прерван: сервер матча недоступен.',
    teleportFailed: 'Не удалось перейти на сервер матча. Попробуйте ещё раз.',
    queueFailed: 'Поиск соперника сейчас недоступен. Попробуйте позже.',
  },
  menuBoard: 'Таблица лидеров',
  rating: 'Рейтинг',
  pvpRecord: 'PvP',
  soloRecord: 'Соло',
  ratingPairLimit: 'без изменений: лимит матчей с этим соперником за сутки',
  ratingPending: 'Рейтинг обновится позже',
  boardLoading: 'Загрузка…',
  boardEmpty: 'Пока никого. Сыграйте матч с соперником — и будете первым.',
  boardFailed: 'Таблица сейчас недоступна. Попробуйте позже.',
  boardYou: 'Вы',
  boardUnranked: 'вне таблицы',
  boardPlayer: 'Игрок',
  cancel: 'Отмена',
  draw: 'НИЧЬЯ',
  surrenderQuestionPvp: 'Сдаться? Победа достанется сопернику.',
  menuHelp: 'Как играть',
  connecting: 'Подключение…',
  gold: 'Золото',
  perSec: '/с',
  veins: 'жил',
  army: 'армия',
  surrender: 'Сдаться',
  surrenderQuestion: 'Сдаться и закончить партию поражением?',
  yes: 'Да, сдаться',
  no: 'Продолжить',
  close: 'Закрыть',
  victory: 'ПОБЕДА',
  defeat: 'ПОРАЖЕНИЕ',
  serverError: 'ОШИБКА СЕРВЕРА',
  statTime: 'Время партии',
  statProduced: 'Нанято юнитов',
  statLost: 'Потеряно юнитов',
  statSpent: 'Потрачено золота',
  again: 'Ещё раз',
  toMenu: 'В меню',
  demolish: 'Снести',
  queueEmpty: 'Очередь пуста',
  queuePaused: 'лимит армии',
  underConstruction: 'Строится',
  buildingReady: 'Готово',
  mineIncome: `Добыча +${ECONOMY.veinIncomePerSec}/с`,
  unitStates: { building: 'строит', attacking: 'атакует', moving: 'движется', idle: 'бездействует' },
  notReady: 'Здание ещё строится',
  hintDefault: 'ЛКМ — выделить / приказ · ПКМ — снять выделение · Q — атака-движение · Пробел — стоп',
  hintAttackMove: 'Атака-движение: укажите точку (ЛКМ) · ПКМ — отмена',
  hintPlacement: 'Выберите место постройки (ЛКМ) · ПКМ — отмена',
  hintBuilding: 'Щелчок по заказу в очереди отменяет его и возвращает золото',
  hintTouchDefault: 'Тап — выбрать или приказ · долгое нажатие и протяжка — рамка · два пальца — зум',
  hintTouchAttackMove: 'Атака-движение: тапните точку · «Атака» ещё раз — отмена',
  hintTouchPlacement: 'Перетащите постройку на место и нажмите «Поставить»',
  hintTouchBuilding: 'Тап по заказу в очереди отменяет его и возвращает золото',
  touchAttack: 'Атака',
  touchStop: 'Стоп',
  touchDeselect: 'Снять',
  touchAll: 'Все',
  touchPlace: 'Поставить',
  touchCancel: 'Отмена',
  goldShort: 'зол.',
  secShort: 'с',
  hp: 'HP',
  unitNames: {
    infantry: 'Пехота',
    archer: 'Лучники',
    cavalry: 'Кавалерия',
    siege: 'Осадное',
    builder: 'Строитель',
  },
  buildingNames: {
    castle: 'Замок',
    tower: 'Башня',
    wall: 'Стена',
    barracks: 'Казармы',
    stable: 'Конюшня',
    workshop: 'Мастерская',
    mine: 'Шахта',
  },
  help: [
    {
      title: 'Цель',
      lines: [
        'Вы — синие, противник — красные. Разрушьте его замок раньше, чем он разрушит ваш.',
        'Стены, башни и замок ломают осадные орудия: по постройкам они бьют ' +
          `в ${COMBAT.siegeBuildingMultiplier} раза сильнее.`,
      ],
    },
    {
      title: 'Первые минуты',
      lines: [
        '1. Кнопками внизу закажите 2–3 пехотинцев.',
        '2. Обведите их рамкой и отправьте к золотой жиле — камням с самородками ближе к реке.',
        `3. Пока отряд стоит у жилы, она даёт +${ECONOMY.veinIncomePerSec} золота/с.`,
        `4. Наймите строителя и поставьте на жилу шахту за ${mine.cost ?? 0}: доход останется, когда отряд уйдёт.`,
        '5. Постройте казармы, конюшню и мастерскую, чтобы нанимать в нескольких местах сразу.',
        '6. Соберите армию с осадными орудиями и ведите её через мост к замку противника.',
      ],
    },
    {
      title: 'Золото и армия',
      lines: [
        `Замок приносит +${ECONOMY.castleIncomePerSec}/с, каждая ваша жила — ещё +${ECONOMY.veinIncomePerSec}/с.`,
        `Жила ваша, если ваш юнит стоит не дальше ${ECONOMY.veinControlRadiusTiles} клеток от неё, ` +
          'а врагов рядом нет, либо на ней стоит ваша шахта.',
        `В очереди до ${queueSize} заказов. Щелчок по заказу отменяет его и возвращает золото.`,
        `В армии не больше ${ECONOMY.armyLimit} юнитов, строители тоже считаются.`,
      ],
    },
    {
      title: 'Кто кого бьёт',
      lines: [
        `Пехота (${UNITS.infantry.cost}) сильна против кавалерии и осадных орудий.`,
        `Лучники (${UNITS.archer.cost}) бьют издалека и сильны против пехоты.`,
        `Кавалерия (${UNITS.cavalry.cost}) быстрая, ловит лучников и осадные орудия.`,
        `Осадное орудие (${UNITS.siege.cost}) ломает постройки, но слабо против юнитов.`,
        `Строитель (${UNITS.builder.cost}) строит здания и не воюет.`,
      ],
    },
    {
      title: 'Управление',
      lines: [
        'Левый щелчок по своему юниту — выделить; зажать и обвести — выделить группу; Shift — добавить.',
        'Ctrl + A — выделить всю армию. Правый щелчок — снять выделение.',
        'Левый щелчок по земле — идти, по врагу — атаковать.',
        'Q, затем левый щелчок — идти и атаковать всех по пути. Пробел — остановиться.',
        `Ctrl + 1–${groups} — запомнить отряд, 1–${groups} — выбрать его.`,
        'Камера: WASD или стрелки, край экрана, зажатая правая кнопка, колесо — приближение, щелчок по миникарте.',
        'Строитель: кнопка постройки внизу, затем левый щелчок по месту. ' +
          'Левый щелчок по недостроенному зданию отправляет выделенных строителей достраивать.',
      ],
    },
    {
      title: 'Управление на телефоне',
      lines: [
        'Тап по своему юниту или постройке — выбрать. Тап по земле — идти, по врагу — атаковать.',
        'Долгое нажатие и протяжка — рамка выделения. Кнопка «Все» выбирает всю армию, «Снять» снимает выделение.',
        'Кнопка «Атака», затем тап — идти и атаковать всех по пути. «Стоп» — остановиться.',
        `Кнопки 1–${TOUCH.groupCount}: тап — выбрать отряд, долгое нажатие — запомнить в него выделенных.`,
        'Камера: протяжка одним пальцем, щипок или кнопки «+» и «−» — приближение, тап по миникарте.',
        'Строитель: кнопка постройки внизу, перетащите постройку на место и нажмите «Поставить». ' +
          'Тап по недостроенному зданию отправляет выделенных строителей достраивать.',
      ],
    },
    {
      title: 'Матч с соперником',
      lines: [
        '«Найти соперника» — партия против другого игрока на той же карте. Правила те же, ИИ не участвует.',
        `Партия длится не дольше ${limitMin} минут: таймер идёт к нулю. Когда время вышло, побеждает тот, у чьего замка больше прочности; при равенстве — ничья.`,
        `Если игрок отключился, матч встаёт на паузу и ждёт его: у каждого ${graceSec} секунд отсутствия на матч. Когда они кончились, отсутствующему засчитывается поражение.`,
        'Сдача отдаёт победу сопернику.',
      ],
    },
  ],
};

const EN: Strings = {
  title: 'SIEGE',
  subtitle: 'Destroy the enemy castle before yours falls',
  menuSolo: 'Play vs AI',
  menuPvp: 'Find opponent',
  searching: 'Looking for an opponent…',
  transferring: 'Opponent found. Moving to the match server…',
  waitingOpponent: 'Waiting for the opponent…',
  returning: 'Returning to the menu…',
  pauseTitle: 'Opponent disconnected',
  pauseLeft: 'Waiting for them to return:',
  notices: {
    noShow: 'The opponent did not connect — the match was cancelled.',
    matchLost: 'The match was interrupted: the match server is unavailable.',
    teleportFailed: 'Could not move to the match server. Please try again.',
    queueFailed: 'Matchmaking is unavailable right now. Please try later.',
  },
  menuBoard: 'Leaderboard',
  rating: 'Rating',
  pvpRecord: 'PvP',
  soloRecord: 'Solo',
  ratingPairLimit: 'unchanged: daily match limit with this opponent',
  ratingPending: 'Rating will update later',
  boardLoading: 'Loading…',
  boardEmpty: 'Nobody here yet. Play a match against an opponent to be the first.',
  boardFailed: 'The leaderboard is unavailable right now. Please try later.',
  boardYou: 'You',
  boardUnranked: 'unranked',
  boardPlayer: 'Player',
  cancel: 'Cancel',
  draw: 'DRAW',
  surrenderQuestionPvp: 'Surrender? Your opponent will win.',
  menuHelp: 'How to play',
  connecting: 'Connecting…',
  gold: 'Gold',
  perSec: '/s',
  veins: 'veins',
  army: 'army',
  surrender: 'Surrender',
  surrenderQuestion: 'Surrender and end the match as a defeat?',
  yes: 'Yes, surrender',
  no: 'Keep playing',
  close: 'Close',
  victory: 'VICTORY',
  defeat: 'DEFEAT',
  serverError: 'SERVER ERROR',
  statTime: 'Match time',
  statProduced: 'Units trained',
  statLost: 'Units lost',
  statSpent: 'Gold spent',
  again: 'Play again',
  toMenu: 'Menu',
  demolish: 'Demolish',
  queueEmpty: 'Queue is empty',
  queuePaused: 'army limit',
  underConstruction: 'Under construction',
  buildingReady: 'Ready',
  mineIncome: `Mining +${ECONOMY.veinIncomePerSec}/s`,
  unitStates: { building: 'building', attacking: 'attacking', moving: 'moving', idle: 'idle' },
  notReady: 'Building is not finished yet',
  hintDefault: 'LMB — select / order · RMB — deselect · Q — attack-move · Space — stop',
  hintAttackMove: 'Attack-move: pick a point (LMB) · RMB — cancel',
  hintPlacement: 'Pick a place for the building (LMB) · RMB — cancel',
  hintBuilding: 'Click a queued order to cancel it and get the gold back',
  hintTouchDefault: 'Tap — select or order · long press and drag — box · two fingers — zoom',
  hintTouchAttackMove: 'Attack-move: tap a point · tap “Attack” again to cancel',
  hintTouchPlacement: 'Drag the building into place and tap “Place”',
  hintTouchBuilding: 'Tap a queued order to cancel it and get the gold back',
  touchAttack: 'Attack',
  touchStop: 'Stop',
  touchDeselect: 'Clear',
  touchAll: 'All',
  touchPlace: 'Place',
  touchCancel: 'Cancel',
  goldShort: 'gold',
  secShort: 's',
  hp: 'HP',
  unitNames: {
    infantry: 'Infantry',
    archer: 'Archers',
    cavalry: 'Cavalry',
    siege: 'Siege',
    builder: 'Builder',
  },
  buildingNames: {
    castle: 'Castle',
    tower: 'Tower',
    wall: 'Wall',
    barracks: 'Barracks',
    stable: 'Stable',
    workshop: 'Workshop',
    mine: 'Mine',
  },
  help: [
    {
      title: 'Goal',
      lines: [
        'You are blue, the enemy is red. Destroy the enemy castle before yours falls.',
        'Walls, towers and the castle are broken by siege engines: they deal ' +
          `${COMBAT.siegeBuildingMultiplier}× damage to buildings.`,
      ],
    },
    {
      title: 'First minutes',
      lines: [
        '1. Use the buttons at the bottom to train 2–3 infantry.',
        '2. Drag a box around them and send them to a gold vein — rocks with nuggets near the river.',
        `3. While the squad stands by the vein it gives +${ECONOMY.veinIncomePerSec} gold/s.`,
        `4. Train a builder and put a mine on the vein for ${mine.cost ?? 0}: the income stays when the squad leaves.`,
        '5. Build barracks, a stable and a workshop to train in several places at once.',
        '6. Gather an army with siege engines and lead it across a bridge to the enemy castle.',
      ],
    },
    {
      title: 'Gold and army',
      lines: [
        `The castle gives +${ECONOMY.castleIncomePerSec}/s, each vein you hold adds +${ECONOMY.veinIncomePerSec}/s.`,
        `A vein is yours while your unit stands within ${ECONOMY.veinControlRadiusTiles} tiles of it ` +
          'with no enemies nearby, or while your mine stands on it.',
        `A queue holds up to ${queueSize} orders. Click an order to cancel it and get the gold back.`,
        `The army is limited to ${ECONOMY.armyLimit} units, builders included.`,
      ],
    },
    {
      title: 'Who beats whom',
      lines: [
        `Infantry (${UNITS.infantry.cost}) is strong against cavalry and siege engines.`,
        `Archers (${UNITS.archer.cost}) shoot from afar and are strong against infantry.`,
        `Cavalry (${UNITS.cavalry.cost}) is fast and hunts archers and siege engines.`,
        `Siege engine (${UNITS.siege.cost}) breaks buildings but is weak against units.`,
        `Builder (${UNITS.builder.cost}) constructs buildings and does not fight.`,
      ],
    },
    {
      title: 'Controls',
      lines: [
        'Left-click your unit to select it; drag a box to select a group; Shift adds to the selection.',
        'Ctrl + A selects the whole army. Right-click clears the selection.',
        'Left-click the ground to move, an enemy to attack.',
        'Q, then left-click — move and attack everything on the way. Space — stop.',
        `Ctrl + 1–${groups} saves a squad, 1–${groups} selects it.`,
        'Camera: WASD or arrows, screen edge, hold the right button, wheel to zoom, click the minimap.',
        'Builder: press a building button at the bottom, then left-click the spot. ' +
          'Left-click an unfinished building to send the selected builders to finish it.',
      ],
    },
    {
      title: 'Touch controls',
      lines: [
        'Tap your unit or building to select it. Tap the ground to move, an enemy to attack.',
        'Long press and drag to box-select. “All” selects the whole army, “Clear” clears the selection.',
        'Tap “Attack”, then tap a point — move and attack everything on the way. “Stop” — stop.',
        `Buttons 1–${TOUCH.groupCount}: tap selects a squad, long press saves the selected units into it.`,
        'Camera: drag with one finger, pinch or use “+” and “−” to zoom, tap the minimap.',
        'Builder: press a building button at the bottom, drag the building into place and tap “Place”. ' +
          'Tap an unfinished building to send the selected builders to finish it.',
      ],
    },
    {
      title: 'Playing an opponent',
      lines: [
        '“Find opponent” starts a match against another player on the same map. Same rules, no AI.',
        `A match lasts at most ${limitMin} minutes: the timer counts down. When time runs out, the castle with more hit points wins; equal castles mean a draw.`,
        `If a player disconnects, the match pauses and waits for them: each player has ${graceSec} seconds of absence per match. When they run out, the absent player loses.`,
        'Surrendering gives the win to your opponent.',
      ],
    },
  ],
};

export const STRINGS: Record<Locale, Strings> = { ru: RU, en: EN };
