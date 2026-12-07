import type { CSSProperties, MouseEvent } from "react";
import { hint } from "./hint";

interface MuteLightProps {
  name: string;
  color: string;
  muted: boolean;
  soloed: boolean;
  /** True when another channel is soloed and this one is therefore silent. */
  silencedBySolo: boolean;
  onToggleMute: () => void;
  onToggleSolo: () => void;
}

/**
 * Lit = this channel is sounding. Click mutes; Ctrl/Cmd+click solos.
 * Mute and solo are local to you, never shared.
 */
export function MuteLight(props: MuteLightProps) {
  const { name, color, muted, soloed, silencedBySolo, onToggleMute, onToggleSolo } = props;
  const sounding = !muted && !silencedBySolo;
  const state = soloed ? "soloed" : muted ? "muted" : silencedBySolo ? "silent (solo elsewhere)" : "on";
  const onClick = (e: MouseEvent) => (e.ctrlKey || e.metaKey ? onToggleSolo() : onToggleMute());
  return (
    <button
      className="mutelight"
      style={{ "--ch": color } as CSSProperties}
      data-lit={sounding || undefined}
      data-solo={soloed || undefined}
      aria-pressed={muted}
      aria-label={`Mute ${name}`}
      onClick={onClick}
      {...hint(`${name} · ${state}`, "click to mute · Ctrl+click to solo · only affects your speakers")}
    >
      <span className="mutelight-dot" />
    </button>
  );
}
