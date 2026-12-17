import type { LinkKind } from "../../domain/links";
import { arrowMarkerId } from "./linkStyle";

const KINDS: LinkKind[] = ["flow", "result", "dependency", "reference"];

/**
 * Arrowheads for every link kind, defined once for the whole canvas. Colours
 * come from CSS classes so they follow the theme tokens.
 */
export function LinkMarkers() {
  return (
    <svg className="link-markers" aria-hidden>
      <defs>
        {KINDS.flatMap((kind) =>
          [false, true].map((isHighlighted) => (
            <marker
              key={arrowMarkerId(kind, isHighlighted)}
              id={arrowMarkerId(kind, isHighlighted)}
              className={`link-marker link-marker--${kind}${isHighlighted ? " is-highlighted" : ""}`}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 1 1.5 L 8.5 5 L 1 8.5 Q 2.6 5 1 1.5 Z" />
            </marker>
          )),
        )}
      </defs>
    </svg>
  );
}
