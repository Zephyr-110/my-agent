import {
  hasVerbatimPrivateLeak as rawHasVerbatimPrivateLeak,
  probeDraftAgainstPublicBoundary as rawProbeDraftAgainstPublicBoundary,
  sanitizeForPet as rawSanitizeForPet,
  sanitizeOpsEventForPet as rawSanitizeOpsEventForPet,
  type SanitizationGateResult,
} from '../memory/sanitizer.js';

export type { SanitizationGateResult };

export type CrossPetBoundaryInput = Parameters<typeof rawSanitizeOpsEventForPet>[0];

/**
 * Single sanctioned Ops -> Pet Sanitization Gate entry point (enforced by boundary rule R5).
 * All operational events, daily notes, task summaries, and nightly dreaming slices
 * crossing into the pet domain MUST pass through this function.
 */
export async function crossPetSanitizationGate(
  params: CrossPetBoundaryInput
): Promise<SanitizationGateResult> {
  return rawSanitizeOpsEventForPet(params);
}

/**
 * Single sanctioned Pet -> Ops objective boundary probe (enforced by boundary rule R5).
 */
export function probePetDraftBoundary(
  draftText: string,
  publicBoundaryDoc?: string
): { clean: boolean; flags: string[] } {
  return rawProbeDraftAgainstPublicBoundary(draftText, publicBoundaryDoc);
}

/**
 * Checks whether a Pet-bound candidate leaks verbatim spans from private Ops source lines (R5).
 */
export function hasPrivateSourceLeak(
  rawPrivateText: string,
  candidate: string,
  publicBoundaryDoc?: string
): boolean {
  return rawHasVerbatimPrivateLeak(rawPrivateText, candidate, publicBoundaryDoc);
}

/**
 * Single sanctioned synchronous pet text redaction helper (enforced by boundary rule R5).
 * Used inside `PetCapabilityAdapter` so every snippet or untrusted text entering Pet is redacted.
 */
export function sanitizePetText(raw: string): string {
  return rawSanitizeForPet(raw);
}
