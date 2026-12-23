import type { Camera } from '../camera/camera';
import { FX, SPRITES, WORLD } from '../game/constants';
import { isCellVisible, type FogGrid } from '../game/fog';
import type { Building, DeathFade, Unit } from '../game/types';
import type { World } from '../game/world';
import { arcLift, crossedPhase, fxNoise } from './fx/fxMath';

const TILE = WORLD.tileSize;
const TAU = Math.PI * 2;

const ARROW = 0;
const STONE = 1;

const SPARK = 0;
const DUST = 1;
const DEBRIS = 2;
const SMOKE = 3;

const PARTICLE_COLORS = [
  FX.colors.spark,
  FX.colors.dust,
  FX.colors.debrisStone,
  FX.colors.debrisWood,
  FX.colors.smoke,
] as const;
const COLOR_SPARK = 0;
const COLOR_DUST = 1;
const COLOR_STONE = 2;
const COLOR_WOOD = 3;
const COLOR_SMOKE = 4;

/**
 * Снаряды и частицы (спека `.claude/grafika-i-animatsii.md` §4.4): только картинка,
 * урон в симуляции мгновенный. Источник — состояние мира: `attackFlash*` юнитов,
 * `shot*` башен и новые затухания построек. Пулы фиксированного размера, без аллокаций
 * в кадре; время — `world.timeSec`, поэтому на паузе всё замирает (после исхода партии
 * время мира стоит, и эффекты доигрываются по реальному времени — см. `update`).
 */
export class FxLayer {
  private readonly projKind = new Uint8Array(FX.maxProjectiles);
  private readonly projFromX = new Float32Array(FX.maxProjectiles);
  private readonly projFromY = new Float32Array(FX.maxProjectiles);
  private readonly projToX = new Float32Array(FX.maxProjectiles);
  private readonly projToY = new Float32Array(FX.maxProjectiles);
  /** Высота над землёй в начале и в конце полёта. */
  private readonly projFromZ = new Float32Array(FX.maxProjectiles);
  private readonly projToZ = new Float32Array(FX.maxProjectiles);
  private readonly projAge = new Float32Array(FX.maxProjectiles);
  private readonly projLife = new Float32Array(FX.maxProjectiles);
  private projCount = 0;

  private readonly partKind = new Uint8Array(FX.maxParticles);
  private readonly partColor = new Uint8Array(FX.maxParticles);
  private readonly partX = new Float32Array(FX.maxParticles);
  private readonly partY = new Float32Array(FX.maxParticles);
  private readonly partVx = new Float32Array(FX.maxParticles);
  private readonly partVy = new Float32Array(FX.maxParticles);
  private readonly partAge = new Float32Array(FX.maxParticles);
  private readonly partLife = new Float32Array(FX.maxParticles);
  private readonly partSize = new Float32Array(FX.maxParticles);
  private partCount = 0;

  private lastTimeSec = 0;
  private lastRealSec = 0;
  /** Счётчик для детерминированного разброса частиц. */
  private seed = 1;
  /** Затухания построек, для которых обломки уже выпущены. */
  private seenFades = new WeakSet<DeathFade>();
  private droppedLogged = false;

  get projectileCount(): number {
    return this.projCount;
  }

  get particleCount(): number {
    return this.partCount;
  }

  /** Обновить эффекты до времени мира и нарисовать их. Вызывается после юнитов и построек. */
  draw(ctx: CanvasRenderingContext2D, camera: Camera, world: World, fog: FogGrid, paused: boolean): void {
    this.update(world, paused, performance.now() / 1000);
    this.render(ctx, camera, fog);
  }

  /**
   * Шаг эффектов без рисования (тестируется в node). Пока партия идёт, часы эффектов —
   * `world.timeSec`. После исхода время мира стоит, поэтому уже летящее доигрывается
   * по реальному времени `realSec` (кроме паузы): обломки павшего замка не зависают.
   */
  update(world: World, paused: boolean, realSec: number): void {
    const time = world.timeSec;
    const prev = this.lastTimeSec;
    this.lastTimeSec = time;
    const realDt = realSec - this.lastRealSec;
    this.lastRealSec = realSec;
    if (time < prev) {
      // Новая партия.
      this.projCount = 0;
      this.partCount = 0;
      this.seenFades = new WeakSet();
    } else if (time > prev) {
      const dt = time - prev;
      if (dt <= FX.maxFrameGapSec) {
        this.emit(world, prev, time);
        this.advance(dt);
      } else {
        // Скачок времени (вкладка была свёрнута): старое не догоняем.
        this.projCount = 0;
        this.partCount = 0;
        this.markFades(world);
      }
    } else if (!paused && world.outcome !== 'playing' && realDt > 0) {
      // Партия окончена: новых выстрелов нет, но обрушение и летящее доигрываются.
      this.emitCollapses(world);
      this.advance(Math.min(realDt, FX.maxFrameGapSec));
    }
  }

  // --- Источники -----------------------------------------------------------------

  private emit(world: World, prev: number, time: number): void {
    const units = world.units;
    for (let i = 0; i < units.length; i++) {
      const unit = units[i];
      if (unit.type === 'cavalry' && unit.attackFlashTtl <= 0 && unit.destination !== undefined) {
        if (crossedPhase(prev, time, FX.hoofDustEverySec, unit.id * SPRITES.phaseSpreadPerId, 0)) {
          this.addParticle(DUST, COLOR_DUST, unit.x, unit.y + SPRITES.footOffsetPx, 0, -6, FX.dustLifeSec, FX.hoofDustSizePx);
        }
        continue;
      }
      if (unit.attackFlashTtl <= 0 || unit.type === 'builder') continue;
      this.emitAttack(unit, prev, time);
    }
    const buildings = world.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const tower = buildings[i];
      if (tower.shotTtl === undefined || tower.shotTtl <= 0) continue;
      if (!crossedPhase(prev, time, FX.towerShotEverySec, tower.id * SPRITES.phaseSpreadPerId, 0)) continue;
      this.emitTowerShot(tower);
    }
    this.emitCollapses(world);
  }

  /** Обломки на месте построек, чьё затухание появилось в мире с прошлого кадра. */
  private emitCollapses(world: World): void {
    for (const fade of world.fades) {
      if (fade.unitType !== undefined || this.seenFades.has(fade)) continue;
      this.seenFades.add(fade);
      this.emitCollapse(fade);
    }
  }

  private markFades(world: World): void {
    for (const fade of world.fades) {
      if (fade.unitType === undefined) this.seenFades.add(fade);
    }
  }

  private emitAttack(unit: Unit, prev: number, time: number): void {
    const cycle = SPRITES.cycleSec.attack;
    const offset = unit.id * SPRITES.phaseSpreadPerId;
    const tx = unit.attackFlashX;
    const ty = unit.attackFlashY;
    if (unit.type === 'archer') {
      if (!crossedPhase(prev, time, cycle, offset, FX.releasePhase.archer)) return;
      this.addProjectile(ARROW, unit.x, unit.y, FX.arrowFromPx, tx, ty, FX.arrowToPx, FX.arrowFlightSec);
      return;
    }
    if (unit.type === 'siege') {
      if (!crossedPhase(prev, time, cycle, offset, FX.releasePhase.siege)) return;
      this.addProjectile(STONE, unit.x, unit.y, FX.stoneFromPx, tx, ty, 0, FX.stoneFlightSec);
      return;
    }
    if (!crossedPhase(prev, time, cycle, offset, FX.releasePhase.melee)) return;
    // Удар приходится рядом с бьющим: центр большой постройки может быть далеко.
    const dx = tx - unit.x;
    const dy = ty - unit.y;
    const dist = Math.hypot(dx, dy);
    const k = dist > FX.meleeReachPx ? FX.meleeReachPx / dist : 1;
    this.burst(SPARK, COLOR_SPARK, unit.x + dx * k, unit.y + dy * k - FX.arrowToPx, FX.sparkCount, FX.sparkSpeedPx, FX.sparkLifeSec, FX.sparkSizePx);
  }

  private emitTowerShot(tower: Building): void {
    this.addProjectile(
      ARROW,
      (tower.col + 0.5) * TILE,
      tower.row * TILE,
      FX.towerMuzzlePx,
      tower.shotX ?? 0,
      tower.shotY ?? 0,
      FX.arrowToPx,
      FX.arrowFlightSec,
    );
  }

  /** Обломки, дым и пыль на месте разрушенной постройки. */
  private emitCollapse(fade: DeathFade): void {
    const tiles = Math.max(1, Math.round(((fade.radius * 2) / TILE) ** 2));
    const spread = fade.radius;
    const debris = tiles * FX.collapseDebrisPerTile;
    for (let i = 0; i < debris; i++) {
      const x = fade.x + (this.rand() - 0.5) * 2 * spread;
      const y = fade.y + (this.rand() - 0.5) * 2 * spread;
      const angle = -Math.PI * (0.15 + 0.7 * this.rand());
      const speed = FX.debrisSpeedPx * (0.5 + this.rand());
      this.addParticle(
        DEBRIS,
        this.rand() > 0.5 ? COLOR_STONE : COLOR_WOOD,
        x,
        y,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed,
        FX.debrisLifeSec * (0.7 + 0.6 * this.rand()),
        FX.debrisSizePx * (0.7 + 0.8 * this.rand()),
      );
    }
    const smoke = tiles * FX.collapseSmokePerTile;
    for (let i = 0; i < smoke; i++) {
      this.addParticle(
        SMOKE,
        i % 2 === 0 ? COLOR_SMOKE : COLOR_DUST,
        fade.x + (this.rand() - 0.5) * 2 * spread,
        fade.y + (this.rand() - 0.5) * 2 * spread,
        (this.rand() - 0.5) * 14,
        -FX.collapseSmokeRisePx * (0.5 + this.rand()),
        FX.collapseSmokeLifeSec * (0.6 + 0.6 * this.rand()),
        FX.collapseSmokeSizePx * (0.7 + 0.6 * this.rand()),
      );
    }
  }

  /** Камень упал: пыль и щепки. */
  private emitImpact(x: number, y: number): void {
    this.burst(DUST, COLOR_DUST, x, y, FX.impactDustCount, FX.dustSpeedPx, FX.dustLifeSec, FX.dustSizePx);
    for (let i = 0; i < FX.impactDebrisCount; i++) {
      const angle = -Math.PI * (0.15 + 0.7 * this.rand());
      const speed = FX.debrisSpeedPx * (0.5 + 0.6 * this.rand());
      this.addParticle(
        DEBRIS,
        this.rand() > 0.5 ? COLOR_STONE : COLOR_WOOD,
        x,
        y,
        Math.cos(angle) * speed,
        Math.sin(angle) * speed,
        FX.debrisLifeSec * (0.6 + 0.5 * this.rand()),
        FX.debrisSizePx,
      );
    }
  }

  private burst(
    kind: number,
    color: number,
    x: number,
    y: number,
    count: number,
    speed: number,
    life: number,
    size: number,
  ): void {
    for (let i = 0; i < count; i++) {
      const angle = TAU * this.rand();
      const v = speed * (0.5 + 0.7 * this.rand());
      this.addParticle(kind, color, x, y, Math.cos(angle) * v, Math.sin(angle) * v * 0.6, life * (0.7 + 0.5 * this.rand()), size);
    }
  }

  private rand(): number {
    return fxNoise(this.seed++);
  }

  // --- Пулы ----------------------------------------------------------------------

  private addProjectile(
    kind: number,
    fromX: number,
    fromY: number,
    fromZ: number,
    toX: number,
    toY: number,
    toZ: number,
    life: number,
  ): void {
    if (this.projCount >= FX.maxProjectiles) {
      this.logDropped('снарядов');
      return;
    }
    const i = this.projCount++;
    this.projKind[i] = kind;
    this.projFromX[i] = fromX;
    this.projFromY[i] = fromY;
    this.projFromZ[i] = fromZ;
    this.projToX[i] = toX;
    this.projToY[i] = toY;
    this.projToZ[i] = toZ;
    this.projAge[i] = 0;
    this.projLife[i] = life;
  }

  private addParticle(
    kind: number,
    color: number,
    x: number,
    y: number,
    vx: number,
    vy: number,
    life: number,
    size: number,
  ): void {
    if (this.partCount >= FX.maxParticles) {
      this.logDropped('частиц');
      return;
    }
    const i = this.partCount++;
    this.partKind[i] = kind;
    this.partColor[i] = color;
    this.partX[i] = x;
    this.partY[i] = y;
    this.partVx[i] = vx;
    this.partVy[i] = vy;
    this.partAge[i] = 0;
    this.partLife[i] = life;
    this.partSize[i] = size;
  }

  private logDropped(what: string): void {
    if (this.droppedLogged) return;
    this.droppedLogged = true;
    console.warn(`[fx] пул ${what} переполнен — часть эффектов не показана`);
  }

  private advance(dt: number): void {
    for (let i = this.projCount - 1; i >= 0; i--) {
      this.projAge[i] += dt;
      if (this.projAge[i] < this.projLife[i]) continue;
      if (this.projKind[i] === STONE) this.emitImpact(this.projToX[i], this.projToY[i]);
      this.removeProjectile(i);
    }
    for (let i = this.partCount - 1; i >= 0; i--) {
      this.partAge[i] += dt;
      if (this.partAge[i] >= this.partLife[i]) {
        this.removeParticle(i);
        continue;
      }
      this.partX[i] += this.partVx[i] * dt;
      this.partY[i] += this.partVy[i] * dt;
      if (this.partKind[i] === DEBRIS) this.partVy[i] += FX.gravityPx * dt;
    }
  }

  /** Удаление перестановкой с последним: порядок частиц не важен. */
  private removeProjectile(i: number): void {
    const last = --this.projCount;
    if (i === last) return;
    this.projKind[i] = this.projKind[last];
    this.projFromX[i] = this.projFromX[last];
    this.projFromY[i] = this.projFromY[last];
    this.projFromZ[i] = this.projFromZ[last];
    this.projToX[i] = this.projToX[last];
    this.projToY[i] = this.projToY[last];
    this.projToZ[i] = this.projToZ[last];
    this.projAge[i] = this.projAge[last];
    this.projLife[i] = this.projLife[last];
  }

  private removeParticle(i: number): void {
    const last = --this.partCount;
    if (i === last) return;
    this.partKind[i] = this.partKind[last];
    this.partColor[i] = this.partColor[last];
    this.partX[i] = this.partX[last];
    this.partY[i] = this.partY[last];
    this.partVx[i] = this.partVx[last];
    this.partVy[i] = this.partVy[last];
    this.partAge[i] = this.partAge[last];
    this.partLife[i] = this.partLife[last];
    this.partSize[i] = this.partSize[last];
  }

  // --- Отрисовка -----------------------------------------------------------------

  private render(ctx: CanvasRenderingContext2D, camera: Camera, fog: FogGrid): void {
    if (this.projCount === 0 && this.partCount === 0) return;
    const zoom = camera.currentZoom;
    const visible = camera.visibleWorldRect();
    const margin = FX.stoneArcPx + FX.collapseSmokeSizePx * 2;
    const minX = visible.x - margin;
    const maxX = visible.x + visible.width + margin;
    const minY = visible.y - margin;
    const maxY = visible.y + visible.height + margin;

    for (let i = 0; i < this.partCount; i++) {
      const x = this.partX[i];
      const y = this.partY[i];
      if (x < minX || x > maxX || y < minY || y > maxY) continue;
      if (!isCellVisible(fog, Math.floor(x / TILE), Math.floor(y / TILE))) continue;
      const t = this.partAge[i] / this.partLife[i];
      const kind = this.partKind[i];
      const sx = camera.screenX(x);
      const sy = camera.screenY(y);
      ctx.fillStyle = PARTICLE_COLORS[this.partColor[i]];
      if (kind === DUST || kind === SMOKE) {
        ctx.globalAlpha = (1 - t) * (kind === SMOKE ? 0.55 : 0.6);
        ctx.beginPath();
        ctx.arc(sx, sy, this.partSize[i] * (0.6 + t) * zoom, 0, TAU);
        ctx.fill();
      } else {
        ctx.globalAlpha = 1 - t * t;
        const size = this.partSize[i] * zoom;
        ctx.fillRect(sx - size / 2, sy - size / 2, size, size);
      }
    }
    ctx.globalAlpha = 1;

    ctx.lineCap = 'round';
    for (let i = 0; i < this.projCount; i++) {
      const t = this.projAge[i] / this.projLife[i];
      const gx = this.projFromX[i] + (this.projToX[i] - this.projFromX[i]) * t;
      const gy = this.projFromY[i] + (this.projToY[i] - this.projFromY[i]) * t;
      if (gx < minX || gx > maxX || gy < minY || gy > maxY) continue;
      if (!isCellVisible(fog, Math.floor(gx / TILE), Math.floor(gy / TILE))) continue;
      const stone = this.projKind[i] === STONE;
      const arc = stone ? FX.stoneArcPx : FX.arrowArcPx;
      const height = this.projFromZ[i] + (this.projToZ[i] - this.projFromZ[i]) * t + arcLift(t, arc);
      const sx = camera.screenX(gx);
      const sy = camera.screenY(gy - height);
      if (stone) {
        ctx.fillStyle = FX.colors.stoneShadow;
        ctx.beginPath();
        ctx.ellipse(camera.screenX(gx), camera.screenY(gy), FX.stoneRadiusPx * zoom, FX.stoneRadiusPx * 0.45 * zoom, 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = FX.colors.stone;
        ctx.strokeStyle = SPRITES.palette.outline;
        ctx.lineWidth = zoom;
        ctx.beginPath();
        ctx.arc(sx, sy, FX.stoneRadiusPx * zoom, 0, TAU);
        ctx.fill();
        ctx.stroke();
        continue;
      }
      // Стрела смотрит по касательной к дуге.
      const dx = this.projToX[i] - this.projFromX[i];
      const dy =
        this.projToY[i] - this.projFromY[i] - (this.projToZ[i] - this.projFromZ[i]) - 4 * arc * (1 - 2 * t);
      const length = Math.hypot(dx, dy) || 1;
      const ux = (dx / length) * FX.arrowLengthPx * zoom;
      const uy = (dy / length) * FX.arrowLengthPx * zoom;
      ctx.strokeStyle = FX.colors.arrow;
      ctx.lineWidth = FX.arrowWidthPx * zoom;
      ctx.beginPath();
      ctx.moveTo(sx - ux, sy - uy);
      ctx.lineTo(sx, sy);
      ctx.stroke();
      ctx.strokeStyle = FX.colors.arrowHead;
      ctx.beginPath();
      ctx.moveTo(sx - ux * 0.22, sy - uy * 0.22);
      ctx.lineTo(sx, sy);
      ctx.stroke();
    }
  }
}
