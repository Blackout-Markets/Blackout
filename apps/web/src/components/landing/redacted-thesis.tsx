"use client";

import { useEffect, useRef, useState } from "react";
import { Redacted } from "./redacted";

/**
 * The thesis sentence. As it scrolls into view, the words a counterparty must
 * never learn get blacked out, one by one. Plain text stays readable for screen
 * readers (bars are decoration over the words, not replacements).
 */
type Part = string | { secret: string };

const SENTENCE: Part[] = [
  "An authorized agent negotiates and settles a trade under fixed policy and cryptographic proof. The market never learns ",
  { secret: "how much it bought" },
  ", ",
  { secret: "the price it would accept" },
  ", or ",
  { secret: "who it traded with" },
  ".",
];

export function RedactedThesis() {
  const ref = useRef<HTMLParagraphElement>(null);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setOn(true), { rootMargin: "0px 0px -35% 0px" });
    if (ref.current) io.observe(ref.current);
    return () => io.disconnect();
  }, []);

  let k = 0;
  return (
    <div>
      <p ref={ref} className="display min-w-0 text-[clamp(1.85rem,4.6vw,4.4rem)] leading-[1.08] text-fg">
        {SENTENCE.map((p, i) => {
          if (typeof p === "string") return <span key={i}>{p}</span>;
          const delay = 250 + k++ * 420;
          return (
            <Redacted
              key={i}
              sealed={on}
              className="text-fg-2 sm:whitespace-nowrap"
              barClassName="inset-x-[-0.06em] top-[0.2em] bottom-[0.1em] bg-paper"
              sealTransition={`transform 700ms cubic-bezier(.7,0,.2,1) ${delay}ms`}
            >
              {p.secret}
            </Redacted>
          );
        })}
      </p>
      <p
        className="label mt-8 transition-opacity duration-700"
        style={{ opacity: on ? 1 : 0, transitionDelay: on ? "1700ms" : "0ms" }}
      >
        Tap a bar to see what stays private
      </p>
    </div>
  );
}
