import { type ReactNode, useEffect, useRef } from "react";

const MAX_TILT_DEG = 5;
/** Sideways speed, in px per ms, at which the card reaches its full tilt. */
const FULL_TILT_SPEED = 0.5;
/** Time constants, in ms, for following the speed and for turning the card. */
const SPEED_SMOOTHING = 50;
const TILT_SMOOTHING = 70;

/**
 * Leans the dragged card towards the side it is moving to and straightens it when it pauses or drops.
 * It follows the card's own position, so mouse, touch and keyboard drags all tilt, and it writes the
 * style directly, so a drag renders nothing extra.
 */
export function DragTilt({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || disabled) return;
    // Turning around its centre leaves the centre in place, so the tilt never feeds back into the speed.
    const centre = () => {
      const rect = node.getBoundingClientRect();
      return rect.left + rect.width / 2;
    };
    let x = centre();
    let time = performance.now();
    let speed = 0;
    let tilt = 0;
    let frame = requestAnimationFrame(function step(now) {
      const elapsed = Math.min(64, now - time);
      if (elapsed > 0) {
        const nextX = centre();
        speed += ((nextX - x) / elapsed - speed) * (1 - Math.exp(-elapsed / SPEED_SMOOTHING));
        const target = MAX_TILT_DEG * Math.max(-1, Math.min(1, speed / FULL_TILT_SPEED));
        tilt += (target - tilt) * (1 - Math.exp(-elapsed / TILT_SMOOTHING));
        node.style.transform = Math.abs(tilt) < 0.05 ? "" : `rotate(${tilt.toFixed(2)}deg)`;
        x = nextX;
        time = now;
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [disabled]);

  return (
    <div ref={ref} className="will-change-transform">
      {children}
    </div>
  );
}
