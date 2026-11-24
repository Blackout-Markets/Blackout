import { X_HANDLE, X_URL } from "@/lib/social";

/** X (Twitter) logo link to the BLACKOUT account. `label` shows the handle next to the logo. */
export function XLink({ label = false, className = "" }: { label?: boolean; className?: string }) {
  return (
    <a
      href={X_URL}
      target="_blank"
      rel="noreferrer"
      aria-label={`BLACKOUT on X (${X_HANDLE})`}
      className={`inline-flex items-center gap-2 text-fg-2 hover:text-fg ${className}`}
    >
      <svg aria-hidden viewBox="0 0 24 24" width={14} height={14} fill="currentColor">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
      {label && <span>{X_HANDLE}</span>}
    </a>
  );
}
