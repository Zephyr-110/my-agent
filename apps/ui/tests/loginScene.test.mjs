import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  applyHomographyPoint,
  computeHomographyMatrix3d,
  easeSignature,
  evaluateDollyFrame,
  formatMatrix3d,
  LOGIN_TIMINGS,
} from '../src/lib/loginCamera.ts';
import {
  computeLandscapeStageLayout,
  computePortraitStageLayout,
  computeQuadClipPath,
  deriveLoginStageFlags,
  isPortraitMobileViewport,
  LOGIN_ASSET_URLS,
  LOGIN_SCREEN_BG,
  SCREEN_CENTER_16X9,
  SCREEN_CENTER_9X16,
  SCREEN_QUAD_16X9,
  SCREEN_QUAD_9X16,
  toHumanLoginError,
} from '../src/lib/loginScene.ts';

const PUBLIC_DIR = path.resolve(import.meta.dirname, '../public');

test('v9 asset registry points strictly to /login-scene-v9 and old /login-scene is retired', () => {
  assert.equal(LOGIN_SCREEN_BG, '#221F1D');
  assert.equal(fs.existsSync(path.join(PUBLIC_DIR, 'login-scene')), false);

  for (const [key, url] of Object.entries(LOGIN_ASSET_URLS)) {
    assert.ok(url.startsWith('/login-scene-v9/'), `${key} must reference /login-scene-v9/: ${url}`);
    const diskPath = path.join(PUBLIC_DIR, url.replace(/^\//, ''));
    assert.ok(fs.existsSync(diskPath), `missing v9 asset on disk for ${key}: ${diskPath}`);
  }
});

test('16:9 and 9:16 screen quad coordinates and cover layouts center cleanly across viewports', () => {
  assert.deepEqual(SCREEN_QUAD_16X9, {
    tl: { x: 44.67, y: 47.95 },
    tr: { x: 51.58, y: 46.2 },
    br: { x: 52.75, y: 65.36 },
    bl: { x: 46.15, y: 70.64 },
  });
  assert.deepEqual(SCREEN_QUAD_9X16, {
    tl: { x: 39.07, y: 46.09 },
    tr: { x: 54.45, y: 44.85 },
    br: { x: 57.04, y: 58.33 },
    bl: { x: 42.37, y: 62.04 },
  });
  assert.match(computeQuadClipPath(SCREEN_QUAD_16X9), /^polygon\(44\.67% 47\.95%,/);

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
    assert.ok(Math.abs(layout.originPct.x - SCREEN_CENTER_16X9.x) < 1e-6);
    assert.ok(Math.abs(layout.originPct.y - SCREEN_CENTER_16X9.y) < 1e-6);
    // Transformed quad center lands dead-on viewport center
    assert.ok(Math.abs(layout.originViewportPx.x + layout.zoomTx - vw / 2) < 1e-6);
    assert.ok(Math.abs(layout.originViewportPx.y + layout.zoomTy - vh / 2) < 1e-6);
  }

  assert.equal(isPortraitMobileViewport(390, 844), true);
  assert.equal(isPortraitMobileViewport(844, 390), false);
  assert.equal(isPortraitMobileViewport(1440, 900), false);

  for (const [vw, vh] of [
    [390, 844],
    [375, 667],
  ]) {
    const portrait = computePortraitStageLayout(vw, vh);
    assert.ok(portrait.stageWidth >= vw - 0.5);
    assert.ok(portrait.stageHeight >= vh - 0.5);
    assert.ok(Math.abs(portrait.stageWidth / portrait.stageHeight - 9 / 16) < 0.001);
    assert.ok(Math.abs(portrait.originPct.x - SCREEN_CENTER_9X16.x) < 1e-6);
    assert.ok(Math.abs(portrait.originViewportPx.x + portrait.zoomTx - vw / 2) < 1e-6);
    assert.ok(Math.abs(portrait.originViewportPx.y + portrait.zoomTy - vh / 2) < 1e-6);
  }
});

test('projective matrix3d homography maps all 4 corners onto slanted CRT quad with sub-micropixel accuracy', () => {
  for (const layout of [
    computeLandscapeStageLayout(1440, 900),
    computeLandscapeStageLayout(1920, 1080),
    computePortraitStageLayout(390, 844),
  ]) {
    const m = computeHomographyMatrix3d(
      layout.viewportWidth,
      layout.viewportHeight,
      layout.quadViewportPx
    );
    assert.match(formatMatrix3d(m), /^matrix3d\(/);

    const pairs = [
      [[0, 0], layout.quadViewportPx.tl],
      [[layout.viewportWidth, 0], layout.quadViewportPx.tr],
      [[layout.viewportWidth, layout.viewportHeight], layout.quadViewportPx.br],
      [[0, layout.viewportHeight], layout.quadViewportPx.bl],
    ];
    for (const [[sx, sy], target] of pairs) {
      const mapped = applyHomographyPoint(m, sx, sy);
      assert.ok(Math.abs(mapped.x - target.x) < 1e-5, `x mismatch: ${mapped.x} vs ${target.x}`);
      assert.ok(Math.abs(mapped.y - target.y) < 1e-5, `y mismatch: ${mapped.y} vs ${target.y}`);
    }
  }
});

test('v9 dolly camera slides Kuku right, blooms screen glow, straightens matrix3d to zero perspective at p=1', () => {
  const layout = computeLandscapeStageLayout(1440, 900);

  // Start frame (t=0): exact unzoomed room, terminal locked to slanted CRT quad
  const start = evaluateDollyFrame(0, layout, 'push');
  assert.equal(start.scene.tx, 0);
  assert.equal(start.scene.ty, 0);
  assert.equal(start.scene.scale, 1);
  assert.equal(start.kuku.tx, 0);
  assert.equal(start.kuku.opacity, 1);
  assert.equal(start.terminalOpacity, 0);
  assert.equal(start.terminalIsIdentity, false);
  assert.ok(Math.abs(start.terminalQuad.tl.x - layout.quadViewportPx.tl.x) < 1e-6);
  assert.ok(Math.abs(start.terminalQuad.br.y - layout.quadViewportPx.br.y) < 1e-6);

  // Early-mid frame (t=0.12 with cubic-bezier(0.16,1,0.3,1)): Kuku slides right, glow expands, perspective partially straightened
  const mid = evaluateDollyFrame(0.12, layout, 'push');
  assert.ok(mid.easedP > 0.45 && mid.easedP < 0.75);
  assert.ok(mid.kuku.tx > 80, `expected Kuku to slide right, got tx=${mid.kuku.tx}`);
  assert.ok(mid.screenGlow.scale > 1.2, `expected fx_screen_glow to expand, got ${mid.screenGlow.scale}`);
  assert.ok(mid.straightenWeight > 0.25 && mid.straightenWeight < 0.7);
  assert.equal(mid.terminalIsIdentity, false);

  // Verify homography at mid-frame maps corners exactly to terminalQuad
  const mappedTr = applyHomographyPoint(mid.terminalMatrix3d, layout.viewportWidth, 0);
  assert.ok(Math.abs(mappedTr.x - mid.terminalQuad.tr.x) < 1e-5);
  assert.ok(Math.abs(mappedTr.y - mid.terminalQuad.tr.y) < 1e-5);

  // Endpoint frame (t=1): zero perspective fullscreen terminal, Kuku fully out of frame
  const end = evaluateDollyFrame(1, layout, 'push');
  assert.equal(end.terminalIsIdentity, true);
  assert.equal(end.terminalOpacity, 1);
  assert.equal(end.kuku.opacity, 0);
  assert.deepEqual(end.terminalQuad, {
    tl: { x: 0, y: 0 },
    tr: { x: layout.viewportWidth, y: 0 },
    br: { x: layout.viewportWidth, y: layout.viewportHeight },
    bl: { x: 0, y: layout.viewportHeight },
  });
  assert.ok(Math.abs(end.scene.tx - layout.zoomTx) < 1e-6);
  assert.ok(Math.abs(end.scene.ty - layout.zoomTy) < 1e-6);

  // Signature easing monotonic & exact endpoints
  assert.equal(easeSignature(0), 0);
  assert.equal(easeSignature(1), 1);
  assert.ok(easeSignature(0.2) > easeSignature(0.1));

  // Reverse pull-back returns cleanly to exact room identity at t=0
  const backStart = evaluateDollyFrame(1, layout, 'pull');
  const backEnd = evaluateDollyFrame(0, layout, 'pull');
  assert.equal(backStart.terminalIsIdentity, true);
  assert.equal(backEnd.scene.scale, 1);
  assert.equal(backEnd.terminalOpacity, 0);
});

test('v9 timings and stage flags match workorder contract', () => {
  assert.equal(LOGIN_TIMINGS.ambientCrossfadeSec, 0.6);
  assert.equal(LOGIN_TIMINGS.turnCrossfadeMs, 120);
  assert.equal(LOGIN_TIMINGS.turnPushTriggerSec, 4.5);
  assert.equal(LOGIN_TIMINGS.pushDurationMs, 2800);
  assert.equal(LOGIN_TIMINGS.pullDurationMs, 2400);
  assert.equal(LOGIN_TIMINGS.idleDriftMs, 30_000);
  assert.ok(LOGIN_TIMINGS.shortReadyMs <= 1000);

  const ambientFlags = deriveLoginStageFlags('ambient', false);
  assert.equal(ambientFlags.showVideoLayer, true);
  assert.equal(ambientFlags.showTurnVideo, false);
  assert.equal(ambientFlags.canClickScreen, true);

  // Turn video stays opaque while video deck fades out during zoom (zero ambient ghost flash)
  const zoomFlags = deriveLoginStageFlags('zoom', false);
  assert.equal(zoomFlags.showVideoLayer, false);
  assert.equal(zoomFlags.showTurnVideo, true);

  const staticFlags = deriveLoginStageFlags('ready', true);
  assert.equal(staticFlags.showVideoLayer, false);
  assert.equal(staticFlags.canClickScreen, false);
  assert.equal(staticFlags.isZoomed, true);
});

test('toHumanLoginError preserves human auth semantics', () => {
  assert.equal(toHumanLoginError(new Error('UNAUTHORIZED: Invalid Master Token')), '口令不对，请再试一次');
  assert.match(toHumanLoginError(new Error('Failed to fetch')), /无法连接到服务端/);
  assert.match(toHumanLoginError(new Error('HTTP 503')), /服务正在启动/);
});
