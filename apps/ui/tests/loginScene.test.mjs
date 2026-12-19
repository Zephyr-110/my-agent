import { ambientLoopOpacity } from '../src/lib/loginVideo.ts';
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
  interpolateDollyProgress,
  LOGIN_TIMINGS,
} from '../src/lib/loginCamera.ts';
import {
  classifyVideoPlayError,
  computeBrandLogoLayout,
  computeLandscapeStageLayout,
  computePortraitStageLayout,
  computeQuadClipPath,
  computeWallGalleryLayout,
  deriveLoginStageFlags,
  FRAMED_PHOTO_CLIP_QUAD,
  getLoginVideoDeckMode,
  isPortraitMobileViewport,
  LANDSCAPE_CROP_ANCHOR_X,
  LANDSCAPE_MEDIA_OBJECT_POSITION,
  LOGIN_ASSET_URLS,
  LOGIN_BRAND_URLS,
  LOGIN_SCREEN_BG,
  PORTRAIT_HIT_QUAD_16X9,
  PORTRAIT_HIT_QUAD_9X16,
  PORTRAIT_MEDIA_OBJECT_POSITION,
  SCREEN_CENTER_16X9,
  SCREEN_QUAD_16X9,
  SCREEN_QUAD_9X16,
  shouldEnterSkipLoginAnimation,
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
    [375, 667],
    [390, 844],
    [430, 932],
  ]) {
    const portrait = computePortraitStageLayout(vw, vh);
    assert.ok(portrait.stageWidth >= vw - 0.5);
    assert.ok(portrait.stageHeight > 0 && portrait.stageHeight < vh);
    assert.ok(Math.abs(portrait.stageWidth / portrait.stageHeight - 16 / 9) < 0.001);
    assert.equal(portrait.mediaObjectPosition, PORTRAIT_MEDIA_OBJECT_POSITION);
    assert.ok(Math.abs(portrait.originPct.x - SCREEN_CENTER_16X9.x) < 1e-6);
    assert.ok(Math.abs(portrait.originPct.y - SCREEN_CENTER_16X9.y) < 1e-6);
    assert.ok(Math.abs(portrait.originViewportPx.x + portrait.zoomTx - vw / 2) < 1e-6);
    assert.ok(Math.abs(portrait.originViewportPx.y + portrait.zoomTy - vh / 2) < 1e-6);
    // Anchored flush to bottom floor so Koukou & Kuku stool stay grounded
    assert.ok(Math.abs(portrait.stageTop + portrait.stageHeight - vh) < 0.5);
  }
  assert.equal(computeLandscapeStageLayout(1440, 900).mediaObjectPosition, LANDSCAPE_MEDIA_OBJECT_POSITION);

  // Desktop rightward crop anchor preserves Koukou (73.01%..92.62%) intact on narrow desktop viewports
  assert.ok(LANDSCAPE_CROP_ANCHOR_X >= 0.68 && LANDSCAPE_CROP_ANCHOR_X <= 0.75);
  for (const [vw, vh] of [
    [1024, 768],
    [1440, 900],
  ]) {
    const narrow = computeLandscapeStageLayout(vw, vh);
    assert.ok(narrow.stageWidth > vw);
    const visRightPct = ((vw - narrow.stageLeft) / narrow.stageWidth) * 100;
    assert.ok(
      visRightPct >= 92.62,
      `${vw}x${vh} desktop right crop ${visRightPct.toFixed(2)}% must keep Koukou complete`
    );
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

test('brand assets exist under 300KB and split wall gallery keeps logo, framed photo, entry CTA, and characters clear', () => {
  for (const [key, url] of Object.entries(LOGIN_BRAND_URLS)) {
    assert.ok(url.startsWith('/brand/'), `${key} must reference /brand/: ${url}`);
    const diskPath = path.join(PUBLIC_DIR, url.replace(/^\//, ''));
    assert.ok(fs.existsSync(diskPath), `missing brand asset on disk for ${key}: ${diskPath}`);
    const stat = fs.statSync(diskPath);
    assert.ok(
      stat.size < 300 * 1024,
      `brand asset ${key} (${stat.size} bytes) must stay under 300 KiB`
    );
  }
  for (const extra of ['favicon-16.png', 'favicon-32.png', 'apple-touch-icon.png']) {
    assert.ok(
      fs.existsSync(path.join(PUBLIC_DIR, 'brand', extra)),
      `missing derived favicon asset: ${extra}`
    );
  }
  assert.match(computeQuadClipPath(FRAMED_PHOTO_CLIP_QUAD), /^polygon\(/);

  // Standard/wide desktop landscape: Coco logo alone top-left with breathing room;
  // framed photo on upper-right dark wall below top-right ghost button & above Koukou
  for (const [vw, vh] of [
    [1920, 1080],
    [1440, 900],
    [1280, 720],
    [2560, 1080],
  ]) {
    const layout = computeLandscapeStageLayout(vw, vh);
    const gallery = computeWallGalleryLayout(layout);
    const logo = computeBrandLogoLayout(layout);
    const visLeft = Math.max(0, -layout.stageLeft);
    const visRight = Math.min(layout.stageWidth, vw - layout.stageLeft);
    const visTop = Math.max(0, -layout.stageTop);

    assert.deepEqual(logo, gallery.logo);
    assert.equal(gallery.arrangement, 'split-wall');
    assert.equal(gallery.photo.visible, true);

    // Logo sits cleanly top-left with generous breathing room
    assert.ok(gallery.logo.left - visLeft >= 28, `${vw}x${vh} logo needs generous left breathing margin`);
    assert.ok(gallery.logo.top - visTop >= 24, `${vw}x${vh} logo needs generous top breathing margin`);
    assert.ok(gallery.logo.centerX + layout.stageLeft < vw * 0.35, `${vw}x${vh} logo must stay on left side`);
    assert.ok(gallery.logo.top + gallery.logo.height <= layout.stageHeight * 0.365 + 0.5);

    // Framed photo sits on upper-right dark wall, clear of logo, top-right ghost CTA (>= 84px), and Koukou (<= 53%)
    assert.ok(gallery.photo.left > gallery.logo.left + gallery.logo.width + 32);
    assert.ok(gallery.photo.left >= layout.stageWidth * 0.62);
    assert.ok(gallery.photo.left + gallery.photo.width <= visRight - 28 + 0.5);
    assert.ok(gallery.photo.top - visTop >= 84, `${vw}x${vh} photo must clear top-right ghost button`);
    assert.ok(gallery.photo.top + gallery.photo.height <= layout.stageHeight * 0.53 + 0.5);
  }

  // Narrow or short landscape: logo-only (framed photo hides so nothing crowds)
  for (const [vw, vh] of [
    [1024, 768],
    [844, 390],
  ]) {
    const layout = computeLandscapeStageLayout(vw, vh);
    const gallery = computeWallGalleryLayout(layout);
    assert.equal(gallery.arrangement, 'logo-only');
    assert.equal(gallery.photo.visible, false);
    assert.ok(gallery.logo.centerX + layout.stageLeft < vw * 0.35);
    assert.ok(gallery.logo.top + gallery.logo.height <= layout.stageHeight * 0.365 + 0.5);
  }

  // Portrait mobile (375x667 / 390x844 / 430x932): top-left lockup + paired framed photo in upper wall above lamp/CRT/characters
  for (const [vw, vh] of [
    [375, 667],
    [390, 844],
    [430, 932],
  ]) {
    const layout = computePortraitStageLayout(vw, vh);
    const gallery = computeWallGalleryLayout(layout);
    assert.equal(gallery.arrangement, 'portrait-pair');
    assert.ok(gallery.logo.centerX + layout.stageLeft < vw * 0.42);
    assert.ok(gallery.logo.left + layout.stageLeft >= 18);
    assert.ok(gallery.logo.top + layout.stageTop >= 30);
    assert.ok(gallery.logo.top + gallery.logo.height <= layout.stageHeight * 0.35);

    assert.equal(gallery.photo.visible, true);
    assert.ok(gallery.photo.left > gallery.logo.left + gallery.logo.width);
    assert.ok(gallery.photo.left + gallery.photo.width + layout.stageLeft <= vw - 18);
    assert.ok(gallery.photo.top + layout.stageTop >= 8);
    assert.ok(gallery.photo.top + gallery.photo.height <= layout.stageHeight * 0.35);
  }
});

test('portrait 16:9 video cover crop preserves CRT, Kuku, and Koukou across 375x667, 390x844, 430x932', () => {
  for (const [vw, vh] of [
    [375, 667],
    [390, 844],
    [430, 932],
  ]) {
    const layout = computePortraitStageLayout(vw, vh);
    const visLeftPct = (-layout.stageLeft / layout.stageWidth) * 100;
    const visRightPct = ((vw - layout.stageLeft) / layout.stageWidth) * 100;

    // 16:9 source bounds: CRT monitor (32.62%..54.0%), Kuku (50.94%..69.38%), Koukou+yarn (73.01%..92.62%)
    assert.ok(visLeftPct <= 32.62, `${vw}x${vh} left crop ${visLeftPct.toFixed(2)}% clips CRT monitor`);
    assert.ok(visRightPct >= 92.62, `${vw}x${vh} right crop ${visRightPct.toFixed(2)}% clips Koukou tail`);
    // CRT screen quad sits completely inside visible viewport
    assert.ok(layout.quadViewportPx.tl.x > 0 && layout.quadViewportPx.br.x < vw);
    assert.ok(layout.quadViewportPx.tl.y > 0 && layout.quadViewportPx.br.y < vh);

    // Generous portrait touch target covers CRT + keyboard and stays well above 48px minimum
    const hitW = ((PORTRAIT_HIT_QUAD_16X9.tr.x - PORTRAIT_HIT_QUAD_16X9.tl.x) / 100) * layout.stageWidth;
    const hitH = ((PORTRAIT_HIT_QUAD_16X9.bl.y - PORTRAIT_HIT_QUAD_16X9.tl.y) / 100) * layout.stageHeight;
    assert.ok(hitW >= 100 && hitH >= 100, `${vw}x${vh} portrait CRT hit target too small: ${hitW}x${hitH}`);
  }

  assert.match(computeQuadClipPath(PORTRAIT_HIT_QUAD_16X9), /^polygon\(/);
  assert.match(computeQuadClipPath(PORTRAIT_HIT_QUAD_9X16), /^polygon\(/);
});

test('portrait video deck enforces single-video loop (no 3-way decode) and classifies Android play() rejections', () => {
  assert.equal(getLoginVideoDeckMode(true), 'portrait-single-loop');
  assert.equal(getLoginVideoDeckMode(false), 'desktop-dual-crossfade');

  const abortErr = Object.assign(new Error('The play() request was interrupted by a call to pause()'), {
    name: 'AbortError',
  });
  const notAllowedErr = Object.assign(new Error('play() failed because the user didn\'t interact'), {
    name: 'NotAllowedError',
  });
  assert.equal(classifyVideoPlayError(abortErr), 'aborted');
  assert.equal(classifyVideoPlayError(notAllowedErr), 'autoplay-blocked');
  assert.equal(classifyVideoPlayError(new Error('unknown playback rejection')), 'autoplay-blocked');
});

test('Enter skips login animation cleanly from every non-ready phase and preserves submit in ready', () => {
  for (const phase of ['ambient', 'returning', 'turn', 'zoom', 'boot']) {
    assert.equal(shouldEnterSkipLoginAnimation(phase, false), true, `${phase} must skip on Enter`);
    assert.equal(shouldEnterSkipLoginAnimation(phase, true), false, `static mode never skips`);
  }
  assert.equal(shouldEnterSkipLoginAnimation('ready', false), false);
  assert.equal(shouldEnterSkipLoginAnimation('success', false), false);

  const layout = computeLandscapeStageLayout(1440, 900);
  const start = evaluateDollyFrame(0, layout, 'push');
  const end = evaluateDollyFrame(1, layout, 'push');
  assert.equal(start.brandLogoOpacity, 1);
  assert.equal(end.brandLogoOpacity, 0);
  assert.equal(end.screenGlow.opacity, 0);
});

test('portrait loop holds the poster over the seek and fades the restarted video back in', () => {
  assert.equal(ambientLoopOpacity(10, 9), 1);
  assert.ok(Math.abs(ambientLoopOpacity(10, 9.6) - 0.5) < 0.001);
  assert.equal(ambientLoopOpacity(10, 9.95), 0);
  assert.equal(ambientLoopOpacity(10, 0), 0);
  assert.equal(ambientLoopOpacity(10, 0.12), 0.5);
  assert.equal(ambientLoopOpacity(10, 0.3), 1);
  assert.equal(ambientLoopOpacity(NaN, 0), 1);
});

test('interrupting a pull continues from the displayed CRT pose on both layouts', () => {
  for (const layout of [computePortraitStageLayout(390, 844), computeLandscapeStageLayout(1280, 800)]) {
    const shown = interpolateDollyProgress(1, 0, 0.19);
    const before = evaluateDollyFrame(shown, layout, 'static');
    const restart = interpolateDollyProgress(shown, 1, 0);
    assert.deepEqual(evaluateDollyFrame(restart, layout, 'static'), before);
    assert.ok(interpolateDollyProgress(shown, 1, 0.1) > shown);
    assert.equal(interpolateDollyProgress(shown, 1, 1), 1);
    for (const end of [0, 1]) {
      let last = 1 - end;
      for (let i = 1; i <= 120; i++) {
        const next = interpolateDollyProgress(1 - end, end, i / 120);
        assert.ok(end ? next >= last : next <= last);
        last = next;
      }
      assert.equal(last, end);
    }
  }
});
