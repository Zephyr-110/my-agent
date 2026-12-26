import { PANEL_EXIT_MS, REDUCED_MOTION_MS } from './motionTimings.ts';

export type ConsoleDirection = 'push' | 'pull';
export type ConsoleMotion = 'dolly' | 'scale' | 'fade';

export const CONSOLE_DOLLY_IN_MS = 360;
export const CONSOLE_DOLLY_OUT_MS = 240;
export const CONSOLE_SCALE_MS = 200;
const ROOM_FADE_IN_MS = 100;

export function chooseConsoleMotion(reduced: boolean, lightTheme: boolean, narrow: boolean, roomReady: boolean): ConsoleMotion {
  if (reduced || lightTheme) return 'fade';
  if (narrow) return 'scale';
  return roomReady ? 'dolly' : 'fade';
}

export function consoleMotionDuration(direction: ConsoleDirection, motion: ConsoleMotion): number {
  if (motion === 'fade') return REDUCED_MOTION_MS;
  if (motion === 'scale') return direction === 'pull' ? PANEL_EXIT_MS : CONSOLE_SCALE_MS;
  return direction === 'push' ? CONSOLE_DOLLY_IN_MS : CONSOLE_DOLLY_OUT_MS;
}

const progress = (elapsed: number, start: number, end: number) =>
  Math.min(1, Math.max(0, (elapsed - start) / (end - start)));

export function consoleDollyFrame(direction: ConsoleDirection, elapsed: number) {
  if (direction === 'push') {
    return {
      revealDestination: elapsed >= 110,
      roomOpacity: progress(elapsed, 0, ROOM_FADE_IN_MS) * (1 - progress(elapsed, 115, CONSOLE_DOLLY_IN_MS)),
      boxProgress: progress(elapsed, 0, ROOM_FADE_IN_MS),
      cameraProgress: progress(elapsed, 35, 280) ** 1.65,
    };
  }
  return {
    revealDestination: elapsed >= 42,
    roomOpacity: progress(elapsed, 0, 38) * (1 - progress(elapsed, 146, CONSOLE_DOLLY_OUT_MS)),
    boxProgress: 1 - progress(elapsed, 88, CONSOLE_DOLLY_OUT_MS),
    cameraProgress: 1 - progress(elapsed, 0, CONSOLE_DOLLY_OUT_MS),
  };
}
