import { COLORS, SPRITES, UNITS } from '../game/constants';
import type { PlayerId, UnitType } from '../game/types';
import {
  drawUnitShadow,
  drawUnitSprite,
  teamPalette,
  unitAnims,
  type TeamPalette,
  type UnitAnim,
} from '../render/sprites/unitSprites';

/**
 * Dev-страница `sprites.html`: лист спрайтов юнитов для утверждения стиля
 * (спека `.claude/grafika-i-animatsii.md`, этап 0). В сборку игры не входит.
 */

const UNIT_TYPES: readonly UnitType[] = ['infantry', 'archer', 'cavalry', 'siege', 'builder'];
const OWNERS: readonly PlayerId[] = ['player', 'ai'];
const ANIM_LABELS: Record<UnitAnim, string> = {
  idle: 'стоит',
  walk: 'идёт',
  attack: 'атакует',
  build: 'строит',
};
const TEAM_LABELS: Record<PlayerId, string> = { player: 'Игрок', ai: 'Противник' };

const LIVE_SCALE = 3;
const SHEET_SCALE = 2;
const WIDTH = 1190;
const LABEL_W = 150;
const LIVE_CELL_W = 172;
const LIVE_ROW_H = 186;
const HEADER_H = 46;
const GAME_STRIP_H = 128;
const SHEET_CELL_W = 84;
const SHEET_ROW_H = 112;
const SECTION_GAP = 40;

const LIVE_H = HEADER_H + UNIT_TYPES.length * LIVE_ROW_H;
const GAME_Y = LIVE_H + SECTION_GAP;
const SHEET_Y = GAME_Y + HEADER_H + GAME_STRIP_H + SECTION_GAP;
const SHEET_H = HEADER_H + UNIT_TYPES.length * OWNERS.length * SHEET_ROW_H;
const HEIGHT = SHEET_Y + SHEET_H + 16;

const TEXT = '#e9dcc0';
const TEXT_DIM = 'rgba(233, 220, 192, 0.6)';

const palettes: Record<PlayerId, TeamPalette> = {
  player: teamPalette(COLORS.teams.player),
  ai: teamPalette(COLORS.teams.ai),
};

function drawGrass(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, grid: boolean): void {
  ctx.fillStyle = COLORS.terrain.plain;
  ctx.fillRect(x, y, w, h);
  if (!grid) return;
  const tile = SPRITES.designTilePx;
  ctx.fillStyle = COLORS.terrain.plainAlt;
  for (let row = 0; row * tile < h; row++) {
    for (let col = row % 2; col * tile < w; col += 2) {
      ctx.fillRect(x + col * tile, y + row * tile, Math.min(tile, w - col * tile), Math.min(tile, h - row * tile));
    }
  }
}

function drawUnit(
  ctx: CanvasRenderingContext2D,
  type: UnitType,
  owner: PlayerId,
  anim: UnitAnim,
  t: number,
  x: number,
  y: number,
  scale: number,
  mirrored: boolean = false,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(mirrored ? -scale : scale, scale);
  drawUnitShadow(ctx, type);
  drawUnitSprite(ctx, type, palettes[owner], anim, t);
  ctx.restore();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, dim: boolean = false, align: CanvasTextAlign = 'left'): void {
  ctx.fillStyle = dim ? TEXT_DIM : TEXT;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

/** Фаза, квантованная по числу кадров атласа: превью показывает ту же дискретность, что будет в игре. */
function framePhase(anim: UnitAnim, cycles: number): number {
  const frames = SPRITES.frames[anim];
  return Math.floor((cycles % 1) * frames) / frames;
}

function drawLive(ctx: CanvasRenderingContext2D, timeSec: number): void {
  ctx.font = '600 14px system-ui, sans-serif';
  label(ctx, 'В движении (×3, кадры как в игре)', 0, 16);
  ctx.font = '12px system-ui, sans-serif';
  for (let o = 0; o < OWNERS.length; o++) {
    const groupX = LABEL_W + o * 3 * LIVE_CELL_W;
    label(ctx, TEAM_LABELS[OWNERS[o]], groupX + 1.5 * LIVE_CELL_W, 16, false, 'center');
  }
  for (let r = 0; r < UNIT_TYPES.length; r++) {
    const type = UNIT_TYPES[r];
    const top = HEADER_H + r * LIVE_ROW_H;
    const anims = unitAnims(type);
    drawGrass(ctx, LABEL_W, top, 6 * LIVE_CELL_W, LIVE_ROW_H - 6, false);
    ctx.font = '600 13px system-ui, sans-serif';
    label(ctx, UNITS[type].name, 0, top + LIVE_ROW_H / 2);
    ctx.font = '12px system-ui, sans-serif';
    for (let o = 0; o < OWNERS.length; o++) {
      for (let a = 0; a < anims.length; a++) {
        const anim = anims[a];
        const cx = LABEL_W + (o * 3 + a + 0.5) * LIVE_CELL_W;
        const t = framePhase(anim, timeSec / SPRITES.cycleSec[anim]);
        // Противник смотрит влево — так проверяется зеркалирование.
        drawUnit(ctx, type, OWNERS[o], anim, t, cx + (o === 0 ? -8 : 8), top + LIVE_ROW_H - 44, LIVE_SCALE, o === 1);
        label(ctx, ANIM_LABELS[anim], cx, top + LIVE_ROW_H - 18, true, 'center');
      }
    }
  }
}

function drawGameStrip(ctx: CanvasRenderingContext2D, timeSec: number): void {
  ctx.font = '600 14px system-ui, sans-serif';
  label(ctx, 'Размер в игре (×1, клетка 32 px)', 0, GAME_Y + 16);
  const top = GAME_Y + HEADER_H;
  drawGrass(ctx, 0, top, WIDTH, GAME_STRIP_H, true);
  const tile = SPRITES.designTilePx;
  // Два ряда: марш навстречу и бой.
  for (let i = 0; i < 14; i++) {
    const type = UNIT_TYPES[i % UNIT_TYPES.length];
    const walkT = framePhase('walk', timeSec / SPRITES.cycleSec.walk + i * 0.17);
    drawUnit(ctx, type, 'player', 'walk', walkT, 40 + i * 38, top + tile * 1.6 + (i % 2) * 10, 1);
    drawUnit(ctx, type, 'ai', 'walk', walkT, WIDTH - 40 - i * 38, top + tile * 1.6 + (i % 2) * 10, 1, true);
  }
  for (let i = 0; i < 10; i++) {
    const type = UNIT_TYPES[i % UNIT_TYPES.length];
    const anim: UnitAnim = type === 'builder' ? 'build' : 'attack';
    const cycles = timeSec / SPRITES.cycleSec[anim] + i * 0.23;
    const t = framePhase(anim, cycles);
    const x = 90 + i * 104;
    drawUnit(ctx, type, 'player', anim, t, x, top + tile * 3.4, 1);
    drawUnit(ctx, UNIT_TYPES[(i + 1) % 4], 'ai', 'attack', framePhase('attack', cycles + 0.4), x + 34, top + tile * 3.4, 1, true);
  }
}

/** Крупные юниты (конница, орудие) на листе кадров рисуются мельче, чтобы влезть в ячейку. */
function sheetScale(type: UnitType): number {
  return type === 'cavalry' || type === 'siege' ? SHEET_SCALE * 0.7 : SHEET_SCALE;
}

function drawSheet(ctx: CanvasRenderingContext2D): void {
  ctx.font = '600 14px system-ui, sans-serif';
  label(ctx, 'Кадры атласа (×2; конница и орудие ×1.4)', 0, SHEET_Y + 16);
  let row = 0;
  for (const type of UNIT_TYPES) {
    for (const owner of OWNERS) {
      const top = SHEET_Y + HEADER_H + row * SHEET_ROW_H;
      ctx.font = '12px system-ui, sans-serif';
      label(ctx, `${UNITS[type].shortName} · ${TEAM_LABELS[owner]}`, 0, top + SHEET_ROW_H / 2, owner === 'ai');
      // Сначала фон всего ряда, потом фигурки: длинное копьё не закрашивается фоном соседней ячейки.
      let cells = 0;
      for (const anim of unitAnims(type)) cells += SPRITES.frames[anim];
      for (let c = 0; c < cells; c++) {
        ctx.fillStyle = c % 2 === 0 ? COLORS.terrain.plain : COLORS.terrain.plainAlt;
        ctx.fillRect(LABEL_W + c * SHEET_CELL_W, top, SHEET_CELL_W, SHEET_ROW_H - 4);
      }
      let col = 0;
      for (const anim of unitAnims(type)) {
        const frames = SPRITES.frames[anim];
        for (let f = 0; f < frames; f++) {
          const x = LABEL_W + col * SHEET_CELL_W;
          drawUnit(ctx, type, owner, anim, f / frames, x + SHEET_CELL_W / 2 - 6, top + SHEET_ROW_H - 16, sheetScale(type));
          if (row === 0) {
            ctx.font = '11px system-ui, sans-serif';
            label(ctx, `${ANIM_LABELS[anim]} ${f + 1}`, x + SHEET_CELL_W / 2, top - 6, true, 'center');
          }
          col++;
        }
      }
      row++;
    }
  }
}

function start(): void {
  const canvas = document.getElementById('sheet');
  if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Не найден canvas #sheet');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D недоступен');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(WIDTH * dpr);
  canvas.height = Math.round(HEIGHT * dpr);
  canvas.style.width = `${WIDTH}px`;
  canvas.style.height = `${HEIGHT}px`;

  const frame = (timeMs: number): void => {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    ctx.textBaseline = 'middle';
    const timeSec = timeMs / 1000;
    drawLive(ctx, timeSec);
    drawGameStrip(ctx, timeSec);
    drawSheet(ctx);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start();
