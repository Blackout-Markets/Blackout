"use client";

import { Redacted } from "./redacted";
import { useInView } from "./use-in-view";

/**
 * The closing line performs itself: a bar runs across the sentence and leaves
 * the last word blacked out. The word stays in the DOM for screen readers.
 */
export function ClosingLine() {
  const [ref, on] = useInView<HTMLHeadingElement>("0px 0px -20% 0px");
  return (
    <h2 ref={ref} className="display relative text-[clamp(2.8rem,6vw,6rem)]">
      <span className="relative">
        Trade without being{" "}
        {/* sweeping bar: crosses the whole line once, then retracts to the right */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-[0.16em] left-[-0.1em] right-[-0.1em] bg-paper"
          style={{
            transform: "scaleX(0)",
            animation: on ? "sweep 1300ms cubic-bezier(.7,0,.2,1) 150ms both" : "none",
          }}
        />
      </span>
      <Redacted
        sealed={on}
        className="whitespace-nowrap"
        barClassName="inset-x-[-0.04em] top-[0.24em] bottom-[0.16em] bg-paper"
        sealTransition="transform 520ms cubic-bezier(.7,0,.2,1) 1250ms"
      >
        read
      </Redacted>
      .
    </h2>
  );
}
