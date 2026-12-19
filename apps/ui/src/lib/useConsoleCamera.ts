import { useCallback, useEffect, useRef, useState } from 'react';
import { LOGIN_ASSET_URLS } from './loginScene';

type Direction = 'push' | 'pull';
export type ConsoleTransition = { direction: Direction; moving: boolean; navigate: () => void };

export function useConsoleCamera() {
  const posterReady = useRef(false);
  const [transition, setTransition] = useState<ConsoleTransition | null>(null);
  useEffect(() => {
    let active = true;
    const poster = new Image();
    poster.src = LOGIN_ASSET_URLS.poster16x9;
    void poster.decode().then(() => { if (active) posterReady.current = true; }).catch(() => {});
    return () => { active = false; };
  }, []);

  const play = useCallback((direction: Direction | null, navigate: () => void) => {
    if (direction && !document.hidden) {
      const moving = posterReady.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      setTransition({ direction, moving, navigate });
    } else {
      setTransition(null);
      navigate();
    }
  }, []);
  const finish = useCallback(() => setTransition(null), []);
  return { play, transition, finish };
}
