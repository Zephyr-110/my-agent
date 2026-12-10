import { useEffect, useState } from 'react';
import { isPortraitMobileViewport } from '../../lib/loginScene';

export interface LoginViewportState {
  layoutWidth: number;
  layoutHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  isPortraitMobile: boolean;
}

function readViewportState(prev?: LoginViewportState): LoginViewportState {
  if (typeof window === 'undefined') {
    return {
      layoutWidth: 1440,
      layoutHeight: 900,
      visualHeight: 900,
      visualOffsetTop: 0,
      isPortraitMobile: false,
    };
  }

  const innerW = window.innerWidth;
  const innerH = window.innerHeight;
  const vv = window.visualViewport;
  const visualHeight = vv ? Math.round(vv.height) : innerH;
  const visualOffsetTop = vv ? Math.round(vv.offsetTop) : 0;

  // Detect soft keyboard shrink on mobile (same width, sharply reduced height):
  // keep stage layout dimensions & portrait flag stable so keyboard never triggers a false landscape flip.
  const sameWidthAsPrev = prev !== undefined && Math.abs(innerW - prev.layoutWidth) < 4;
  const keyboardShrunkInnerH =
    prev !== undefined &&
    sameWidthAsPrev &&
    prev.isPortraitMobile &&
    innerH < prev.layoutHeight * 0.78 &&
    innerW < 768;

  const layoutWidth = innerW;
  const layoutHeight = keyboardShrunkInnerH && prev ? prev.layoutHeight : innerH;

  let isPortraitMobile = isPortraitMobileViewport(layoutWidth, layoutHeight);
  if (keyboardShrunkInnerH && prev) {
    isPortraitMobile = prev.isPortraitMobile;
  }

  return {
    layoutWidth,
    layoutHeight,
    visualHeight: Math.max(200, visualHeight),
    visualOffsetTop: Math.max(0, visualOffsetTop),
    isPortraitMobile,
  };
}

/**
 * Tracks both stable layout viewport (for scene cover & orientation) and live `visualViewport`
 * (for keeping the mobile terminal input comfortably above the virtual keyboard).
 * Survives portrait <-> landscape rotation cleanly without remounting or dropping password state.
 */
export function useLoginVisualViewport(): LoginViewportState {
  const [state, setState] = useState<LoginViewportState>(() => readViewportState());

  useEffect(() => {
    const sync = () => {
      setState((prev) => {
        const next = readViewportState(prev);
        if (
          next.layoutWidth === prev.layoutWidth &&
          next.layoutHeight === prev.layoutHeight &&
          next.visualHeight === prev.visualHeight &&
          next.visualOffsetTop === prev.visualOffsetTop &&
          next.isPortraitMobile === prev.isPortraitMobile
        ) {
          return prev;
        }
        return next;
      });
    };

    const onOrientationChange = () => {
      // Orientation change always establishes a fresh layout baseline (not a keyboard shrink)
      window.requestAnimationFrame(() => {
        setState(() => readViewportState());
      });
    };

    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', onOrientationChange);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', sync);
    vv?.addEventListener('scroll', sync);

    return () => {
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', onOrientationChange);
      vv?.removeEventListener('resize', sync);
      vv?.removeEventListener('scroll', sync);
    };
  }, []);

  return state;
}
