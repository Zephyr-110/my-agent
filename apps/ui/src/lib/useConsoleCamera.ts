import { useCallback, useEffect, useRef, useState } from 'react';
import { LOGIN_ASSET_URLS } from './loginScene';
import { CONTROL_MS } from './motionTimings';
import { chooseConsoleMotion, consoleMotionDuration, type ConsoleDirection, type ConsoleMotion } from './consoleTransition';

type ConsoleRoomAnchor = Pick<DOMRectReadOnly, 'left' | 'top' | 'width' | 'height'>;

export type ConsoleTransition = {
  direction: ConsoleDirection;
  motion: ConsoleMotion;
  anchor: ConsoleRoomAnchor | null;
  startedAt: number;
  navigate: () => void;
};

export function useConsoleCamera() {
  const posterReady = useRef(false);
  const panelAnchor = useRef<{ bounds: ConsoleRoomAnchor | null; width: number; height: number } | null>(null);
  const [transition, setTransition] = useState<ConsoleTransition | null>(null);
  useEffect(() => {
    let active = true;
    const poster = new Image();
    poster.src = LOGIN_ASSET_URLS.poster16x9;
    void poster.decode().then(() => { if (active) posterReady.current = true; }).catch(() => {});
    return () => { active = false; };
  }, []);

  const play = useCallback((
    direction: ConsoleDirection | null,
    navigate: () => void,
    chatRoom: ConsoleRoomAnchor | null,
    lightTheme: boolean,
  ) => {
    if (!direction || document.hidden) {
      setTransition(null);
      navigate();
      return;
    }
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (direction === 'push') panelAnchor.current = { bounds: chatRoom, width, height };
    const remembered = panelAnchor.current;
    const anchor = remembered?.width === width && remembered.height === height ? remembered.bounds : null;
    const motion = chooseConsoleMotion(
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      lightTheme,
      width < 768 || height >= width,
      posterReady.current,
    );
    setTransition({ direction, motion, anchor, startedAt: performance.now(), navigate });
    if (motion !== 'dolly') navigate();
  }, []);

  const finish = useCallback((completed: ConsoleTransition) => {
    setTransition((current) => current === completed ? null : current);
  }, []);

  useEffect(() => {
    if (!transition || transition.motion === 'dolly') return;
    const duration = consoleMotionDuration(transition.direction, transition.motion);
    // The incoming pane finishes on animationend. Guard against a hidden or cancelled pane.
    const timeout = window.setTimeout(() => finish(transition), duration + CONTROL_MS);
    return () => window.clearTimeout(timeout);
  }, [finish, transition]);

  return { play, transition, finish };
}
