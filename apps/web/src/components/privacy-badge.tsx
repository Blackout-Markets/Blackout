import { PRIVACY_MODE_LABEL, privacyModeAvailable, type PrivacyMode } from "@blackout/schemas";
import { LIVE_CAPABILITIES } from "@/lib/capabilities";

/** Renders a privacy-mode label only in the state the system can actually back (brief §15). */
export function PrivacyBadge({ mode, preview = false }: { mode: PrivacyMode; preview?: boolean }) {
  const live = privacyModeAvailable(mode, LIVE_CAPABILITIES);
  return (
    <span
      className={
        "inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11px] uppercase tracking-wider " +
        (live ? "border-celadon/30 bg-celadon-900 text-celadon" : "border-line text-fg-3")
      }
      title={live ? "Live" : preview ? "Runs in this dev build only, not deployed" : "Not yet live, planned milestone"}
    >
      <span className={"size-1.5 rounded-full " + (live ? "bg-celadon" : "bg-fg-3/50")} />
      {PRIVACY_MODE_LABEL[mode]}
    </span>
  );
}
