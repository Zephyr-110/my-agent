import { CONTROL_MS, PANEL_MS, PERSONA_SCENE_MS, SCENE_MS } from './motionTimings.ts';

type Direction = -1 | 1;
type FrameFactory = (direction: Direction, travel: number) => Keyframe[];
interface MotionChoice {
  id: string;
  label: string;
  ms: number;
  easing: string;
  frames: FrameFactory;
}

const glide = 'cubic-bezier(.22,.74,.18,1)';
const settle = 'cubic-bezier(.18,.78,.27,1)';
const soft = 'cubic-bezier(.25,.1,.25,1)';
const slide = (x: number, y = 0) => `translate3d(${x}px,${y}px,0)`;
const rest = { transform: 'none', opacity: 1 };
const from = (transform: string, opacity = 0.25) => ({ transform, opacity });
const middle = (transform: string, offset: number) => ({ transform, offset, opacity: 1 });
const reveal = (start: string, end: string) => [
  { clipPath: start, opacity: 0.65 }, { clipPath: end, opacity: 1 },
];

// All poses are relative to the incoming surface. No clones, snapshots or scroll offsets.
export const SWITCH_MOTIONS = [
  { id: 'snap', label: '磁吸', ms: PANEL_MS, easing: glide, frames: (d, t) => [
    from(slide(d * t) + ' scale(.97)'), middle(slide(-d * 3), .68), rest,
  ] },
  { id: 'fade', label: '淡入', ms: CONTROL_MS, easing: 'ease-out', frames: () => [
    { opacity: 0.2 }, { opacity: 1 },
  ] },
  { id: 'glide', label: '平移', ms: PERSONA_SCENE_MS, easing: glide, frames: (d, t) => [
    from(slide(d * t * 1.6)), rest,
  ] },
  { id: 'lift', label: '浮起', ms: PANEL_MS, easing: settle, frames: (_, t) => [
    from(slide(0, t) + ' scale(.98)'), rest,
  ] },
  { id: 'spring', label: '弹簧', ms: 340, easing: settle, frames: (d, t) => [
    from(slide(d * t * 1.5)), middle(slide(-d * 7), .48), middle(slide(d * 2), .78), rest,
  ] },
  { id: 'jelly', label: '果冻', ms: 360, easing: soft, frames: () => [
    from('scale(.89,1.035)'), middle('scale(1.025,.96)', .48), middle('scale(.99,1.012)', .76), rest,
  ] },
  { id: 'bounce', label: '轻跳', ms: 320, easing: settle, frames: (d, t) => [
    from(slide(d * t, 10)), middle(slide(d * 5, -9), .4), middle('scale(1.01,.98)', .75), rest,
  ] },
  { id: 'swing', label: '摇摆', ms: SCENE_MS, easing: soft, frames: d => [
    from(`rotate(${d * 5}deg) scale(.92)`), middle(`rotate(${-d * 1.8}deg)`, .5),
    middle(`rotate(${d * .65}deg)`, .76), rest,
  ] },
  { id: 'zoom', label: '推近', ms: PANEL_MS, easing: glide, frames: () => [
    from('scale(.86)'), rest,
  ] },
  { id: 'pull', label: '拉远', ms: PANEL_MS, easing: soft, frames: () => [
    from('scale(1.12)'), rest,
  ] },
  { id: 'page', label: '翻页', ms: 310, easing: settle, frames: (d, t) => [
    from(`perspective(1100px) translateX(${d * t}px) rotateY(${-d * 26}deg) scale(.93)`), rest,
  ] },
  { id: 'fold', label: '折叠', ms: 290, easing: glide, frames: d => [
    from(`perspective(1100px) rotateX(${d * 28}deg) scaleY(.83)`), rest,
  ] },
  { id: 'iris', label: '涟漪', ms: 350, easing: glide, frames: d => {
    const at = d > 0 ? '75% 68%' : '25% 68%';
    return reveal(`circle(0% at ${at})`, `circle(120% at ${at})`);
  } },
  { id: 'wipe', label: '斜切', ms: 300, easing: soft, frames: d => reveal(
    d > 0 ? 'polygon(100% 0,100% 0,100% 100%,120% 100%)' : 'polygon(0 0,0 0,-20% 100%,0 100%)',
    d > 0 ? 'polygon(-20% 0,100% 0,100% 100%,0 100%)' : 'polygon(0 0,120% 0,100% 100%,0 100%)',
  ) },
  { id: 'curtain', label: '拉幕', ms: 320, easing: glide, frames: () =>
    reveal('inset(0 50% 0 50%)', 'inset(0 0% 0 0%)') },
  { id: 'aperture', label: '开合', ms: 300, easing: settle, frames: () =>
    reveal('inset(45% 10% round 36px)', 'inset(0% 0% round 0px)') },
] as const satisfies readonly MotionChoice[];

export type SwitchStyle = typeof SWITCH_MOTIONS[number]['id'];
const key = 'coco.switch-motion.v1';
let unsavedStyle: SwitchStyle | undefined;

export function resolveMotion(id?: string | null): typeof SWITCH_MOTIONS[number] {
  return SWITCH_MOTIONS.find(item => item.id === id) ?? SWITCH_MOTIONS[0];
}

export function getSwitchStyle(): SwitchStyle {
  if (unsavedStyle) return unsavedStyle;
  try { return resolveMotion(window.localStorage.getItem(key)).id; }
  catch { return 'snap'; }
}

export function saveSwitchStyle(style: SwitchStyle) {
  try {
    window.localStorage.setItem(key, style);
    unsavedStyle = undefined;
  } catch {
    // A full or read-only WebView store may still return a previous value.
    unsavedStyle = style;
  }
}

export function switchFrames(id: SwitchStyle, direction: Direction, compact: boolean) {
  const motion: MotionChoice = resolveMotion(id);
  return motion.frames(direction, compact ? 20 : 32);
}

export function playSwitchMotion(el: HTMLElement | null, direction: Direction, style = getSwitchStyle()) {
  if (!el?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const choice = resolveMotion(style);
  const compact = window.matchMedia('(max-width: 767px), (pointer: coarse)').matches;
  return el.animate(switchFrames(choice.id, direction, compact), {
    id: 'switch-' + choice.id, duration: choice.ms, easing: choice.easing,
  });
}
