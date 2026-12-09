import "./void-orb.css";
import { cn } from "@/lib/utils";

interface VoidOrbProps {
  /** Diameter in pixels of the sphere (the ring and glow extend a bit beyond it). */
  size?: number;
  className?: string;
}

/**
 * Animated 3D-looking VOID CHAT logo (pure CSS, no extra libraries).
 * Respects prefers-reduced-motion with a static version.
 */
export function VoidOrb({ size = 136, className }: VoidOrbProps) {
  return (
    <div
      className={cn("void-orb", className)}
      style={{ ["--orb-size" as string]: `${size}px` }}
      role="img"
      aria-label="VOID CHAT logo"
    >
      <div className="void-orb__halo" />
      <div className="void-orb__ring void-orb__ring--back" aria-hidden="true">
        <div className="void-orb__disk">
          <div className="void-orb__disk-spin" />
        </div>
      </div>
      <div className="void-orb__sphere" aria-hidden="true">
        <div className="void-orb__bands" />
        <div className="void-orb__sweep" />
        <div className="void-orb__shade" />
        <div className="void-orb__core" />
      </div>
      <div className="void-orb__ring void-orb__ring--front" aria-hidden="true">
        <div className="void-orb__disk">
          <div className="void-orb__disk-spin" />
        </div>
      </div>
    </div>
  );
}

/** Small, static orb for headers and the assistant avatar. */
export function VoidOrbMini({ className }: { className?: string }) {
  return <div className={cn("void-orb-mini h-7 w-7", className)} aria-hidden="true" />;
}

export function VoidWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("font-semibold tracking-[0.14em]", className)}>
      VOID <span className="text-glow">CHAT</span>
    </span>
  );
}
