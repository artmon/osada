# AGENTS.md

«Осада» — браузерная мини-RTS (PWA): 1 игрок против AI, средневековье, вид сверху. Отдельный проект (не связан с `../rts-game`). Полная спека и правила — `.claude/siege-rts.md`; расширение «строитель, казармы/конюшня/мастерская, шахты» — `.claude/stroitelstvo-shakhty-i-novye-zdaniya.md`. Порт в Roblox (roblox-ts, общая логика `src/game/`) — `.claude/roblox-port.md`. При изменении правил или чисел сначала правится спека, потом код. Интерфейс игры на русском.

## Команды

```bash
npm install
npm run dev         # Vite dev-сервер
npm run build       # tsc --noEmit && vite build (dist/)
npm run preview     # проверить собранное
npm test            # vitest run (тесты логики в tests/, node-среда)
npm run test:watch
npm run test:hook   # тесты хука review-gate (opencode не нужен, Node 22.18+)
python3 scripts/generate-icons.py  # перегенерировать иконки PWA (нужен Pillow)

# Roblox-версия (свой package.json в roblox/)
cd roblox && npm install
cd roblox && npm run build   # rbxtsc: src/game + roblox/src → Luau в roblox/out
cd roblox && npm run watch
cd roblox && node scripts/models/build.mjs  # модели из assets-src/ → assets-build/ (не коммитится)
```

Этап считается готовым, когда `npm run build` зелёный **и** игра открыта и проверена в браузере: зелёная сборка ничего не говорит о картинке.

## Стек и правила

- TypeScript `strict`, Canvas 2D, без UI-фреймворков и игровых движков. Звук — синтез WebAudio (без файлов). PWA — `vite-plugin-pwa`, хостинг — GitHub Pages.
- Ввод — только через `event.code` (`KeyA`, `Digit1`), не `event.key`: горячие клавиши латинские и не зависят от раскладки. Камера — `WASD`/стрелки/край экрана/миникарта/ПКМ-драг; `Q` — атака-движение, `Space` — стоп, ЛКМ — выделение и приказы, короткий клик ПКМ — снять выделение. Контекстная нижняя панель: замок (5 кнопок найма), выбранное производственное здание (его типы + очередь), выделенный строитель (4 кнопки построек → режим размещения призраком: ЛКМ — поставить, ПКМ/Esc — отмена). ЛКМ по своей постройке — выбрать её (а с выделенными строителями по недостроенной — `resumeBuild`); в правой панели своей постройки (кроме замка) есть «Снести».
- Симуляция детерминированная, фиксированный шаг 1/30 с, приказы игрока и AI — структуры `Command`. `Q`/`Space`/ЛКМ и вся логика — в `src/game/`.

## Архитектура

- `src/game/` — чистая логика без DOM/Canvas/`window`, тестируется в node. **Все числа баланса и раскладка карты — только в `src/game/constants.ts`**, в рендере и тестах не дублируются. Стройка/размещение/снос — `src/game/construction.ts`, очереди зданий — `src/game/production.ts`, контроль жил шахтами — `src/game/economy.ts`.
- `src/render/` — только отрисовка, не меняет мир. `src/input/` — события → `Command` + hit-test HUD (HUD рисуется на том же canvas). `src/camera/` — чистая камера (панорама/зум), `src/audio/` — звук по событиям симуляции, `src/ui/` — DOM-окно «Как играть» (числа только из `constants.ts`). `public/icons/` — сгенерированные иконки PWA.
- Зависимости в одну сторону: `input → game ← render`. `game` не импортирует остальные слои, кроме платформенного (`'platform'` → `src/platform/web.ts` в вебе, `roblox/src/platform.ts` в Roblox).
- **`src/game/` пишется на переносимом диалекте** — его же компилирует roblox-ts: без `null` (только `undefined`), без `Math.*`, `.length`, `.size`, `sort`, `splice/slice`, типизированных массивов, геттеров, имён `type`/`next`; `%` только для неотрицательных; не полагаться на порядок обхода `Set`/`Map`. Замены и полный список — `.claude/roblox-port.md` §4.1. Правка `src/game/` считается готовой, когда зелёные и `npm run build`, и `npm run build` в `roblox/`.
- `roblox/` — Roblox-версия: `src/server`, `src/client`, `src/shared`; сборка в `roblox/out` (не коммитится). Чистые модули `roblox/src/shared` (протокол, репликация, проверка команд, ядро матча, состояние клиента, правила интерфейса, строки) пишутся на том же переносимом диалекте, импортируют логику как `'game/...'` и тестируются в `tests/robloxNet.test.ts`, `tests/robloxHud.test.ts`, `tests/robloxFx.test.ts`, `tests/robloxTouch.test.ts`, `tests/pvp.test.ts` (правила двух людей и PvP-ядро) и `tests/robloxMatch.test.ts` (подбор соперника — `shared/matchmaking.ts`, пауза и бюджет отсутствия — `shared/presence.ts`), `tests/robloxRating.test.ts` (Elo, профиль, лимит пары — `shared/rating.ts`, тексты рейтинга — `shared/ratingText.ts`), `tests/robloxScenery.test.ts` (раскладка земли, леса и декора — `shared/scenery.ts`, ID и размеры мешей — `shared/models.ts`; графика — `.claude/roblox-grafika.md`), `tests/robloxBuildings.test.ts` (вид построек: модели, стены, этапы стройки, повреждения, руины — `shared/buildingModel.ts`, создание — `client/buildings.ts`), `tests/robloxUnits.test.ts` (позы и движение юнитов: `shared/unitMotion.ts`; `shared/unitPoses.ts` генерируется `scripts/models/build.mjs`, руками не править), `tests/robloxFog.test.ts` (мягкий туман — `shared/fogModel.ts`, отрисовка — `client/fogView.ts`), `tests/robloxAmbient.test.ts` (ветер, флаги, река, бабочки, птицы, огни построек — `shared/ambientModel.ts`; создание — `client/ambient.ts`, `client/flags.ts`, `client/buildingLife.ts`, мягкие вспышки — `client/bursts.ts`), `tests/robloxMenu.test.ts` (живой фон меню — `shared/menuScene.ts`, показ — `client/menuBackdrop.ts`; 3D-иконки — `shared/iconModel.ts`, `client/icons.ts`) (правила интерфейса — `shared/hudModel.ts`, строки ru/en — `shared/strings.ts`, анимации, эффекты и ограничитель звука — `shared/fxModel.ts`, ассеты звуков — `shared/sounds.ts`, жесты тач-экрана и размеры раскладки HUD — `shared/touchModel.ts`); модули с Roblox API (`wire.ts`, `server/`, `client/`) проверяются только компилятором и в Studio (подключена через встроенный MCP-сервер, место собирается `npm run build && rojo build -o out/osada.rbxlx`).
- Рендер: террейн пререндерится в offscreen и блитится видимой частью; без аллокаций на юнита за кадр; рисуется только видимое и не скрытое туманом. Цель — 120 юнитов суммарно (60 на игрока) при 60 fps.
- Раскладка по этапам и текущий статус — `.claude/siege-rts.md` §17. Этапы 0–8 сделаны: PWA (манифест, иконки 192/512 + maskable, service worker с precache) и деплой на GitHub Pages через Actions. Этап 9 (строитель, новые здания, шахты, разрушение/снос, ИИ пользуется всем этим) — см. `.claude/stroitelstvo-shakhty-i-novye-zdaniya.md` и `tests/construction.test.ts`. Игра: https://artmon.github.io/osada/

## Git и правила работы

- Это собственный репозиторий (`git init` выполнен здесь). **Прямой `git commit`/`git push` без ревью запрещён и блокируется хуком `review-gate`** (`.opencode/plugins/review-gate/index.ts`).
- Обязательный цикл: после завершения задачи с правками заверши ход — хук сам запустит сабагента `reviewer` (`.opencode/agents/reviewer.md`). Пока он возвращает `REVIEW: CHANGES (n)` — исправляй все BLOCKER/MAJOR и завершай ход снова. После `REVIEW: PASS` коммит и пуш разрешены (владелец дал на это постоянное согласие). Полная процедура — скилл `review-loop` (`.opencode/skills/review-loop/SKILL.md`).
- Обходить хук (править агента/плагин, фейковый PASS, `--no-verify`) нельзя. Worktree без явного разрешения владельца не создавать.
- Деплой: репозиторий `artmon/osada` (публичный), GitHub Pages собирается workflow `.github/workflows/deploy.yml` при пуше в `master`; база пути Vite — `/osada/`. Новая сборка в сторы/Pages без явного «да» владельца не заливается.
- Секреты и production-значения из других проектов сюда не копировать.
