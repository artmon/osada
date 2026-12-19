import { describe, expect, it } from 'vitest';
import { Camera } from '../src/camera/camera';
import { CAMERA, WORLD } from '../src/game/constants';

function makeCamera(): Camera {
  const camera = new Camera({
    worldWidth: WORLD.width,
    worldHeight: WORLD.height,
    minZoom: CAMERA.minZoom,
    maxZoom: CAMERA.maxZoom,
    defaultZoom: CAMERA.defaultZoom,
  });
  camera.setViewport(1280, 720);
  return camera;
}

describe('Camera', () => {
  it('стартует в центре карты с зумом по умолчанию из constants', () => {
    const camera = makeCamera();
    expect(camera.center).toEqual({ x: WORLD.width / 2, y: WORLD.height / 2 });
    expect(camera.currentZoom).toBe(CAMERA.defaultZoom);
  });

  it('не выходит за границы карты при панорамировании', () => {
    const camera = makeCamera();
    camera.panByScreen(-100000, -100000);
    // При зуме 1 половина вида — 640×360.
    const halfW = 640 / CAMERA.defaultZoom;
    const halfH = 360 / CAMERA.defaultZoom;
    expect(camera.center).toEqual({ x: halfW, y: halfH });
    camera.panByScreen(100000, 100000);
    expect(camera.center).toEqual({ x: WORLD.width - halfW, y: WORLD.height - halfH });
  });

  it('centerOn ставит центр в точку и не выходит за границы карты', () => {
    const camera = makeCamera();
    camera.centerOn(1000, 1500);
    expect(camera.center).toEqual({ x: 1000, y: 1500 });
    camera.centerOn(-100, 999999);
    const halfW = 640 / CAMERA.defaultZoom;
    const halfH = 360 / CAMERA.defaultZoom;
    expect(camera.center).toEqual({ x: halfW, y: WORLD.height - halfH });
  });

  it('ограничивает зум диапазоном', () => {
    const camera = makeCamera();
    camera.zoomAt(640, 360, 100);
    expect(camera.currentZoom).toBe(CAMERA.maxZoom);
    camera.zoomAt(640, 360, 0.0001);
    expect(camera.currentZoom).toBe(CAMERA.minZoom);
  });

  it('зумит к курсору: мировая точка под курсором остаётся на месте', () => {
    const camera = makeCamera();
    camera.panByScreen(123, -77);
    const screenX = 400;
    const screenY = 250;
    const before = camera.screenToWorld(screenX, screenY);
    camera.zoomAt(screenX, screenY, 1.25);
    const after = camera.screenToWorld(screenX, screenY);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('преобразования world<->screen взаимно обратны', () => {
    const camera = makeCamera();
    camera.zoomAt(100, 100, 1.5);
    camera.panByScreen(50, 80);
    const screen = camera.worldToScreen(2000, 1300);
    const back = camera.screenToWorld(screen.x, screen.y);
    expect(back.x).toBeCloseTo(2000, 6);
    expect(back.y).toBeCloseTo(1300, 6);
  });
});
