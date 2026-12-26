import type { ReactNode } from 'react';
import { useAnimatedPresence } from '../lib/motionOrchestration';

/** Keep the existing content through collapse without leaving controls in the tab order. */
export function AnimatedDisclosure({ open, children }: { open: boolean; children: ReactNode }) {
  const presence = useAnimatedPresence(open, 'grid-template-rows');
  if (!presence.mounted) return null;
  return (
    <div
      className="disclosure-panel"
      data-open={open}
      inert={!open}
      aria-hidden={!open}
      onTransitionEnd={presence.onTransitionEnd}
    >
      <div className="min-h-0 overflow-clip">{children}</div>
    </div>
  );
}
