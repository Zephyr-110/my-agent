import { LOGIN_TIMINGS } from './loginCamera.ts';

// Give the decoder a 100 ms margin to seek behind the poster, even with dropped frames.
export function ambientLoopOpacity(duration: number, time: number) {
  if (!Number.isFinite(duration)) return 1;
  const fadeIn = time / (LOGIN_TIMINGS.videoToStaticCrossfadeMs / 1000);
  const fadeOut = (duration - time - 0.1) / LOGIN_TIMINGS.ambientCrossfadeSec;
  return Math.max(0, Math.min(1, fadeIn, fadeOut));
}

// `playing` can precede the first composited frame on Android. Keep the matching
// poster (or previous video) visible until the decoder has submitted a frame.
export function watchFrames(video: HTMLVideoElement, draw: (seconds: number) => boolean) {
  let id = 0;
  const schedule = () => {
    if (typeof video.requestVideoFrameCallback === 'function') {
      id = video.requestVideoFrameCallback((_, frame) => {
        if (draw(frame.mediaTime)) schedule();
      });
    } else {
      id = requestAnimationFrame(() => {
        if (video.readyState < 2 || video.seeking || draw(video.currentTime)) schedule();
      });
    }
  };
  schedule();
  return () => {
    if (typeof video.cancelVideoFrameCallback === 'function') video.cancelVideoFrameCallback(id);
    else cancelAnimationFrame(id);
  };
}
