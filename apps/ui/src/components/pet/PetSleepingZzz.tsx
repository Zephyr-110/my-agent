/**
 * Pure-CSS floating `Z` letters rendered above sleeping Koukou.
 * Animation lives exclusively in `src/motion.css` (`.pet-sleeping-zzz*`) and
 * degrades cleanly under `@media (prefers-reduced-motion: reduce)`.
 */
export function PetSleepingZzz() {
  return (
    <div
      aria-hidden="true"
      data-pet-sleeping-zzz="true"
      className="pet-sleeping-zzz pointer-events-none select-none"
    >
      <span className="pet-sleeping-zzz-item pet-sleeping-zzz-1">z</span>
      <span className="pet-sleeping-zzz-item pet-sleeping-zzz-2">Z</span>
      <span className="pet-sleeping-zzz-item pet-sleeping-zzz-3">Z</span>
    </div>
  );
}
