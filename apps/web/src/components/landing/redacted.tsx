"use client";

import { useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

/**
 * A word under a redaction bar that the visitor can peek at: tap/click (or
 * Enter/Space) wipes the bar off and tints the word, tap again seals it back.
 * The text is always in the DOM; the bar is decoration (aria-hidden).
 *
 * `sealed` is the owner's animation state (bar drawn or not). It stays one
 * element either way (no remount), so the owner's draw-in transition still runs;
 * it is only interactive while sealed.
 */
export function Redacted({
  children,
  sealed,
  barClassName,
  sealTransition,
  className = "",
  revealedClassName = "!text-celadon",
  onReveal,
  origin = "left",
}: {
  children: ReactNode;
  sealed: boolean;
  barClassName: string;
  /** Transition used when the bar draws in (owner's timing, incl. delay). */
  sealTransition: string;
  className?: string;
  revealedClassName?: string;
  onReveal?: () => void;
  /** Side the bar grows from when sealing; the reveal wipes toward the other side. */
  origin?: "left" | "right";
}) {
  const [revealed, setRevealed] = useState(false);
  const peeking = sealed && revealed;
  const barStyle: CSSProperties = {
    transform: sealed && !revealed ? "scaleX(1)" : "scaleX(0)",
    transformOrigin: peeking ? (origin === "left" ? "right" : "left") : origin,
    transition: peeking ? "transform 560ms cubic-bezier(.7,0,.2,1)" : sealTransition,
  };
  const toggle = () => {
    if (!revealed) onReveal?.();
    setRevealed((r) => !r);
  };
  const interactive = sealed
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-pressed": revealed,
        title: revealed ? "Seal again" : "Tap to reveal",
        onClick: toggle,
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle();
          }
        },
      }
    : {};

  return (
    <span
      {...interactive}
      data-redacted={sealed ? (revealed ? "revealed" : "sealed") : "open"}
      className={
        "relative transition-colors duration-500 " +
        (sealed
          ? "cursor-pointer select-none focus-visible:outline-1 focus-visible:outline-offset-4 focus-visible:outline-celadon "
          : "") +
        className +
        (peeking ? " " + revealedClassName : "")
      }
    >
      {children}
      <span aria-hidden className={"pointer-events-none absolute " + barClassName} style={barStyle} />
    </span>
  );
}
