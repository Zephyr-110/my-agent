import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLandscapeStageLayout,
  computePortraitStageLayout,
  isPortraitMobileViewport,
  SCREEN_CENTER_16X9,
  SCREEN_RECT_16X9,
  SCREEN_RECT_9X16,
  toHumanLoginError,
} from '../src/lib/loginScene.ts';

test('16:9 landscape camera centers CRT screen cleanly without clipping across desktop ratios', () => {
  for (const [vw, vh] of [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [2560, 1080],
    [1024, 768],
  ]) {
    const layout = computeLandscapeStageLayout(vw, vh);
    assert.ok(layout.stageWidth >= vw - 0.5);
    assert.ok(layout.stageHeight >= vh - 0.5);
    assert.ok(Math.abs(layout.stageWidth / layout.stageHeight - 16 / 9) < 0.001);

    // Verify transformed screen center lands dead-on viewport center (vw/2, vh/2)
    const originViewportX = (vw - layout.stageWidth) / 2 + (SCREEN_CENTER_16X9.x / 100) * layout.stageWidth;
    const originViewportY = (vh - layout.stageHeight) / 2 + (SCREEN_CENTER_16X9.y / 100) * layout.stageHeight;
    assert.ok(Math.abs(originViewportX + layout.zoomTx - vw / 2) < 0.5);
    assert.ok(Math.abs(originViewportY + layout.zoomTy - vh / 2) < 0.5);

    // Verify scaled screen fits cleanly inside viewport without clipping
    const scaledH = (SCREEN_RECT_16X9.h / 100) * layout.stageHeight * layout.zoomScale;
    const scaledW = (SCREEN_RECT_16X9.w / 100) * layout.stageWidth * layout.zoomScale;
    assert.ok(scaledH <= vh + 0.5, `${vw}x${vh} scaledH=${scaledH}`);
    assert.ok(scaledW <= vw + 0.5, `${vw}x${vh} scaledW=${scaledW}`);
    assert.ok(layout.zoomScale >= 1.6 && layout.zoomScale <= 2.33);
  }
});

test('9:16 portrait layout covers 390x844 and provides readable CRT terminal dimensions', () => {
  assert.equal(isPortraitMobileViewport(390, 844), true);
  assert.equal(isPortraitMobileViewport(844, 390), false);
  assert.equal(isPortraitMobileViewport(1440, 900), false);

  const portrait = computePortraitStageLayout(390, 844);
  assert.ok(portrait.stageWidth >= 390);
  assert.ok(portrait.stageHeight >= 844);
  assert.ok(Math.abs(portrait.screenPixelW - portrait.stageWidth * (SCREEN_RECT_9X16.w / 100)) < 0.5);
  assert.ok(portrait.screenPixelW >= 280 && portrait.screenPixelW <= 340);
  assert.ok(portrait.screenPixelH >= 240);
});

test('toHumanLoginError preserves human auth semantics', () => {
  assert.equal(toHumanLoginError(new Error('UNAUTHORIZED: Invalid Master Token')), '口令不对，请再试一次');
  assert.match(toHumanLoginError(new Error('Failed to fetch')), /无法连接到服务端/);
  assert.match(toHumanLoginError(new Error('HTTP 503')), /服务正在启动/);
});
