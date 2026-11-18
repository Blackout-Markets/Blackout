import { z } from "zod";

/**
 * Privacy modes (brief §15). The UI must label every surface with the mode that is
 * ACTUALLY functional. "BLACKOUT" may only be shown once every component in
 * BLACKOUT_MODE_REQUIREMENTS is live — see `privacyModeAvailable`.
 */
export const PrivacyMode = z.enum(["PRIVATE_COORDINATION", "SHIELDED_SETTLEMENT", "BLACKOUT"]);
export type PrivacyMode = z.infer<typeof PrivacyMode>;

export const PRIVACY_MODE_LABEL: Record<PrivacyMode, string> = {
  PRIVATE_COORDINATION: "Private Coordination",
  SHIELDED_SETTLEMENT: "Shielded Settlement",
  BLACKOUT: "BLACKOUT Mode",
};

export const Capability = z.enum([
  "encrypted_quotes",
  "shielded_intent",
  "policy_bound_agent",
  "proof_gated_conditions",
  "shielded_settlement",
  "selective_disclosure",
  "proof_receipt",
]);
export type Capability = z.infer<typeof Capability>;

export const PRIVACY_MODE_REQUIREMENTS: Record<PrivacyMode, Capability[]> = {
  PRIVATE_COORDINATION: ["encrypted_quotes"],
  SHIELDED_SETTLEMENT: ["shielded_settlement", "selective_disclosure"],
  BLACKOUT: [
    "shielded_intent",
    "encrypted_quotes",
    "policy_bound_agent",
    "proof_gated_conditions",
    "shielded_settlement",
    "selective_disclosure",
    "proof_receipt",
  ],
};

export function privacyModeAvailable(mode: PrivacyMode, live: ReadonlySet<Capability>): boolean {
  return PRIVACY_MODE_REQUIREMENTS[mode].every((c) => live.has(c));
}

/** Disclosure audiences (brief §9.6). There is deliberately no "master" audience. */
export const ViewAudience = z.enum(["OWNER", "COUNTERPARTY", "AUDITOR", "PUBLIC"]);
export type ViewAudience = z.infer<typeof ViewAudience>;
