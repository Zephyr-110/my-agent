import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceHorizontalSwipe,
  createSwipeTracker,
  drawerProgress,
  edgeStretch,
  isLeftEdgeSwipeStart,
} from '../src/lib/mobileSwipe.ts';

function runSequence(points, direction) {
  let tracker = createSwipeTracker(points[0]);
  for (let i = 1; i < points.length; i += 1) {
    const step = advanceHorizontalSwipe(tracker, points[i], direction);
    tracker = step.state;
    if (step.action !== 'none') {
      return { action: step.action, lock: tracker.lock, stepIndex: i };
    }
  }
  return { action: 'none', lock: tracker.lock, stepIndex: points.length - 1 };
}

test('pure left swipe closes drawer', () => {
  const result = runSequence(
    [
      { x: 220, y: 300 },
      { x: 200, y: 300 },
      { x: 180, y: 300 },
      { x: 165, y: 300 },
    ],
    'close'
  );
  assert.equal(result.action, 'trigger');
  assert.equal(result.lock, 'horizontal');
});

test('30-degree diagonal left swipe locks horizontal and closes drawer', () => {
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
  assert.equal(result.action, 'trigger');
  assert.equal(result.lock, 'horizontal');
});

test('horizontal lock ignores subsequent vertical thumb curve', () => {
  const result = runSequence(
    [
      { x: 240, y: 300 },
      { x: 220, y: 304 }, // locks horizontal (dx=20, dy=4)
      { x: 204, y: 344 }, // heavy vertical drift after lock must NOT cancel
      { x: 188, y: 380 }, // reaches 52px horizontal -> still closes
    ],
    'close'
  );
  assert.equal(result.action, 'trigger');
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
  assert.equal(result.action, 'cancel');
  assert.equal(result.lock, 'vertical');
});

test('left-edge right swipe opens drawer cleanly', () => {
  assert.equal(isLeftEdgeSwipeStart(12), true);
  assert.equal(isLeftEdgeSwipeStart(40), false);
  const result = runSequence(
    [
      { x: 12, y: 320 },
      { x: 30, y: 328 },
      { x: 64, y: 345 },
    ],
    'open'
  );
  assert.equal(result.action, 'trigger');
  assert.equal(result.lock, 'horizontal');
});

test('drag progress follows the finger, clamps at the stops and reverses before release', () => {
  assert.equal(drawerProgress(false, 146, 292), 0.5);
  assert.equal(drawerProgress(true, -136, 272), 0.5);
  assert.equal(drawerProgress(true, -400, 292), 0);
  assert.equal(drawerProgress(false, 400, 292), 1);
  const start = createSwipeTracker({ x: 5, y: 80 });
  const far = advanceHorizontalSwipe(start, { x: 185, y: 83 }, 'open');
  assert.equal(far.action, 'trigger');
  assert.equal(advanceHorizontalSwipe(far.state, { x: 19, y: 86 }, 'open').action, 'none');
});

test('edge stretch is symmetric, resisted and bounded', () => {
  assert.equal(edgeStretch(0), 0);
  assert.equal(edgeStretch(-30), -edgeStretch(30));
  assert.ok(edgeStretch(30) > 0 && edgeStretch(30) < 30);
  assert.ok(edgeStretch(2000) <= 36);
});
