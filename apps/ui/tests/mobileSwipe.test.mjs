import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceHorizontalSwipe,
  createSwipeTracker,
  createVelocityTracker,
  drawerProgress,
  settleDrawer,
  edgeStretch,
  isLeftEdgeSwipeStart,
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

test('vertical list scroll cancels horizontal swipe and never triggers close', () => {
  const result = runSequence(
    [
      { x: 140, y: 500 },
      { x: 136, y: 478 }, // vertical dominates -> cancel
      { x: 110, y: 410 },
      { x: 75, y: 340 },
    ],
    'close'
  );
  assert.equal(result.lock, 'vertical');
});

test('wider left zone leaves room for system back and ignores page-center swipes', () => {
  assert.equal(isLeftEdgeSwipeStart(12), false);
  assert.equal(isLeftEdgeSwipeStart(40), true);
  assert.equal(isLeftEdgeSwipeStart(90), true);
  assert.equal(isLeftEdgeSwipeStart(130), false);
  const result = runSequence(
    [
      { x: 42, y: 320 },
      { x: 60, y: 328 },
      { x: 94, y: 345 },
    ],
    'open'
  );
  assert.equal(result.lock, 'horizontal');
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
