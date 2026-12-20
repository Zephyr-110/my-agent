import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceHorizontalSwipe,
  createSwipeTracker,
  createVelocityTracker,
  drawerProgress,
  settleDrawer,
  edgeStretch,
  isDrawerOpenSwipeStart,
  swipeDisplacementX,
} from '../src/lib/mobileSwipe.ts';

function runSequence(points, direction) {
  let tracker = createSwipeTracker(points[0]);
  for (let i = 1; i < points.length; i += 1) {
    tracker = advanceHorizontalSwipe(tracker, points[i], direction);
  }
  return tracker;
}

test('pure left swipe starts tracking a close', () => {
  const result = runSequence(
    [
      { x: 220, y: 300 },
      { x: 200, y: 300 },
      { x: 180, y: 300 },
      { x: 165, y: 300 },
    ],
    'close'
  );
  assert.equal(result.lock, 'horizontal');
  assert.deepEqual(result.lockOrigin, { x: 200, y: 300 });
});

test('30-degree diagonal left swipe locks horizontal for closing', () => {
  // tan(30deg) ~= 0.577 => for dx=-60, dy=+34.6
  const result = runSequence(
    [
      { x: 240, y: 300 },
      { x: 222, y: 310 },
      { x: 202, y: 322 },
      { x: 180, y: 335 },
    ],
    'close'
  );
  assert.equal(result.lock, 'horizontal');
});

test('horizontal lock ignores subsequent vertical thumb curve', () => {
  const result = runSequence(
    [
      { x: 240, y: 300 },
      { x: 220, y: 304 }, // locks horizontal (dx=20, dy=4)
      { x: 204, y: 344 }, // heavy vertical drift after lock must NOT cancel
      { x: 188, y: 380 }, // still tracking despite vertical drift
    ],
    'close'
  );
  assert.equal(result.lock, 'horizontal');
});

test('vertical list scroll cancels horizontal swipe early and never triggers open or close', () => {
  const closeResult = runSequence(
    [
      { x: 140, y: 500 },
      { x: 136, y: 478 }, // vertical dominates -> cancel
      { x: 110, y: 410 },
      { x: 75, y: 340 },
    ],
    'close'
  );
  assert.equal(closeResult.lock, 'vertical');

  const openResult = runSequence(
    [
      { x: 260, y: 500 },
      { x: 263, y: 488 }, // 12px vertical scroll -> cancels before horizontal drift can hijack
      { x: 320, y: 480 },
    ],
    'open'
  );
  assert.equal(openResult.lock, 'vertical');
  assert.equal(swipeDisplacementX(openResult, 320), 0);
});

test('full-screen open trigger reserves the 24px system back edge and accepts center and right starts', () => {
  assert.equal(isDrawerOpenSwipeStart(-1), false);
  assert.equal(isDrawerOpenSwipeStart(0), false);
  assert.equal(isDrawerOpenSwipeStart(12), false);
  assert.equal(isDrawerOpenSwipeStart(23.9), false);
  assert.equal(isDrawerOpenSwipeStart(24), true);
  assert.equal(isDrawerOpenSwipeStart(40), true);
  assert.equal(isDrawerOpenSwipeStart(90), true);
  assert.equal(isDrawerOpenSwipeStart(195), true);
  assert.equal(isDrawerOpenSwipeStart(320), true);
  assert.equal(isDrawerOpenSwipeStart(389), true);

  for (const startX of [42, 195, 310]) {
    const result = runSequence(
      [
        { x: startX, y: 320 },
        { x: startX + 18, y: 328 },
        { x: startX + 52, y: 345 },
      ],
      'open'
    );
    assert.equal(result.lock, 'horizontal');
  }
});

test('locking anchors displacement at the lock point with zero dead-zone jump on open and close', () => {
  const panelWidth = 292;
  const openPoints = [180, 182, 184, 186, 188, 190, 192, 194].map((x) => ({ x, y: 300 }));
  let tracker = createSwipeTracker(openPoints[0]);
  const openPx = [0];
  for (let i = 1; i < openPoints.length; i += 1) {
    tracker = advanceHorizontalSwipe(tracker, openPoints[i], 'open');
    const progress = drawerProgress(0, swipeDisplacementX(tracker, openPoints[i].x), panelWidth);
    openPx.push(progress * panelWidth);
  }
  // Undecided at 182/184/186, locks at 188 with 0px jump, then advances smoothly by 2px per frame.
  assert.deepEqual(openPx, [0, 0, 0, 0, 0, 2, 4, 6]);
  for (let i = 1; i < openPx.length; i += 1) {
    assert.ok(openPx[i] - openPx[i - 1] <= 2 + 1e-9, `step ${i} jumped by ${openPx[i] - openPx[i - 1]}px`);
  }

  // Delayed diagonal lock after >8px must also start from 0px at the actual lock point.
  const diagonalPoints = [
    { x: 200, y: 300 },
    { x: 208, y: 307 }, // |dx|=8 <= 7*1.2=8.4 -> undecided
    { x: 216, y: 314 }, // |dx|=16 <= 14*1.2=16.8 -> undecided
    { x: 224, y: 315 }, // |dx|=24 > 15*1.2=18 -> locks at x=224
    { x: 230, y: 315 },
  ];
  let diag = createSwipeTracker(diagonalPoints[0]);
  const diagDx = [];
  for (let i = 1; i < diagonalPoints.length; i += 1) {
    diag = advanceHorizontalSwipe(diag, diagonalPoints[i], 'open');
    diagDx.push(swipeDisplacementX(diag, diagonalPoints[i].x));
  }
  assert.deepEqual(diagDx, [0, 0, 0, 6]);

  // Closing swipe also produces 0px jump at lock and tracks smoothly leftward afterward.
  const closePoints = [260, 256, 252, 248, 244].map((x) => ({ x, y: 300 }));
  let closeTracker = createSwipeTracker(closePoints[0]);
  const closePx = [panelWidth];
  for (let i = 1; i < closePoints.length; i += 1) {
    closeTracker = advanceHorizontalSwipe(closeTracker, closePoints[i], 'close');
    const progress = drawerProgress(1, swipeDisplacementX(closeTracker, closePoints[i].x), panelWidth);
    closePx.push(progress * panelWidth);
  }
  assert.deepEqual(closePx, [292, 292, 292, 288, 284]);
});

test('drag progress follows the finger, clamps at the stops and reverses before release', () => {
  assert.equal(drawerProgress(0, 146, 292), 0.5);
  assert.equal(drawerProgress(1, -136, 272), 0.5);
  assert.equal(drawerProgress(1, -400, 292), 0);
  assert.equal(drawerProgress(0, 400, 292), 1);
  assert.equal(drawerProgress(0.75, -73, 292), 0.5);
});

test('slow releases use the midpoint, fast flicks can override it in either direction', () => {
  assert.equal(settleDrawer(0.49, 0.12), false);
  assert.equal(settleDrawer(0.51, -0.12), true);
  assert.equal(settleDrawer(0.2, 0.65), true);
  assert.equal(settleDrawer(0.85, -0.7), false);
});

test('only recent movement counts after a reversal or a pause', () => {
  const sample = createVelocityTracker();
  sample(40, 0);
  assert.equal(sample(240, 80), 2.5);
  assert.equal(settleDrawer(0.57, sample(206, 130)), false);
  assert.equal(settleDrawer(0.57, sample(206, 260)), true);
});

test('a delayed touchend at the last move position preserves a quick flick', () => {
  const sample = createVelocityTracker();
  sample(50, 0);
  sample(125, 31);
  sample(159, 81);
  assert.equal(settleDrawer(109 / 292, sample(159, 137)), true);
  assert.equal(settleDrawer(109 / 292, sample(159, 210)), false);
});

test('edge stretch is symmetric, resisted and bounded', () => {
  assert.equal(edgeStretch(0), 0);
  assert.equal(edgeStretch(-30), -edgeStretch(30));
  assert.ok(edgeStretch(30) > 0 && edgeStretch(30) < 30);
  assert.ok(edgeStretch(2000) <= 36);
});
