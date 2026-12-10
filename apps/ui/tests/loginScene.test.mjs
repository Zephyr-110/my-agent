import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEPTH_MULTIPLIERS,
  easeOverShoulder,
  evaluateOverShoulderFrame,
  LAMP_DUST_PARTICLES,
  LOGIN_TIMINGS,
} from '../src/lib/loginCamera.ts';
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

test('over-the-shoulder camera has lateral arc, depth parallax order, slight overshoot, and 0.000px landing alignment', () => {
  const layout = computeLandscapeStageLayout(1440, 900);

  // Start frame (t=0): exact identity
  const start = evaluateOverShoulderFrame(0, layout, 'push');
  assert.equal(start.crt.tx, 0);
  assert.equal(start.crt.ty, 0);
  assert.equal(start.crt.scale, 1);
  assert.equal(start.fg.scale, 1);

  // Mid frame (t=0.5): distinct lateral arc (non-linear) & strict fg > mid > dust > crt scale hierarchy
  const mid = evaluateOverShoulderFrame(0.5, layout, 'push');
  assert.ok(mid.crt.tx < layout.zoomTx * mid.easedP - 30, 'expected non-linear lateral arc around Kuku');
  assert.ok(mid.fg.scale > mid.mid.scale && mid.mid.scale > mid.dust.scale && mid.dust.scale > mid.crt.scale);
  assert.ok(mid.fg.tx < mid.crt.tx - 150, 'expected Kuku foreground to sweep left past viewer shoulder');
  assert.ok(mid.fg.ty > mid.crt.ty + 80, 'expected Kuku foreground to sweep down out of frame');

  // Slight overshoot settle near t=0.88 followed by exact 1.000 landing
  const nearEnd = easeOverShoulder(0.88);
  assert.ok(nearEnd > 1.0 && nearEnd < 1.025, `expected subtle overshoot near 0.88, got ${nearEnd}`);
  assert.equal(easeOverShoulder(1), 1);

  // Endpoint frame (t=1): exact frozen CRT landing with zero drift
  const end = evaluateOverShoulderFrame(1, layout, 'push');
  assert.ok(Math.abs(end.crt.tx - layout.zoomTx) < 1e-6);
  assert.ok(Math.abs(end.crt.ty - layout.zoomTy) < 1e-6);
  assert.ok(Math.abs(end.crt.scale - layout.zoomScale) < 1e-6);
  assert.equal(end.fg.opacity, 0);

  // Depth hierarchy & lamp-cone dust bounds
  assert.ok(DEPTH_MULTIPLIERS.fgKuku > DEPTH_MULTIPLIERS.midKoukou && DEPTH_MULTIPLIERS.midKoukou > DEPTH_MULTIPLIERS.crtLanding);
  assert.equal(LAMP_DUST_PARTICLES.length, 10);
  for (const p of LAMP_DUST_PARTICLES) {
    assert.ok(p.leftPct >= 15 && p.leftPct <= 34, `dust particle ${p.id} must stay inside lamp cone`);
    assert.ok(p.topPct >= 38 && p.topPct <= 70, `dust particle ${p.id} must stay inside lamp cone`);
  }

  // Timings match revised workorder spec
  assert.equal(LOGIN_TIMINGS.turnFadeMs, 400);
  assert.equal(LOGIN_TIMINGS.turnPauseMs, 300);
  assert.equal(LOGIN_TIMINGS.pushDurationMs, 2800);
  assert.ok(LOGIN_TIMINGS.pullDurationMs <= LOGIN_TIMINGS.pushDurationMs);
  assert.equal(LOGIN_TIMINGS.idleDriftMs, 30_000);
  assert.ok(LOGIN_TIMINGS.shortReadyMs <= 1000);
});
