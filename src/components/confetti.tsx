import type { CSSProperties } from "react";

const PIECE_COUNT = 60;
// The app's own palette (globals.css :root), plus a lighter green and a gold.
const COLORS = ["#16705a", "#2b6de0", "#e88b2a", "#c94b47", "#7cc576", "#f2c94c"];

// Spread from the index rather than Math.random() so the server render and the
// client hydration agree on every piece's position.
function spread(index: number, salt: number): number {
  const x = Math.sin(index * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

// One celebratory burst that falls once and stays out of the way: decorative
// only, never intercepts a click, and skipped entirely under reduced motion.
export function Confetti() {
  return (
    <div className="confetti" aria-hidden="true">
      {Array.from({ length: PIECE_COUNT }, (_, index) => (
        <span
          key={index}
          className="confetti-piece"
          style={
            {
              left: `${spread(index, 1) * 100}%`,
              background: COLORS[index % COLORS.length],
              animationDelay: `${spread(index, 2) * 0.8}s`,
              animationDuration: `${2.6 + spread(index, 3) * 1.6}s`,
              "--confetti-drift": `${(spread(index, 4) - 0.5) * 160}px`,
              "--confetti-spin": `${360 + spread(index, 5) * 720}deg`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
