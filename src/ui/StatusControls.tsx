import type { CSSProperties } from "react";
import { hint } from "./hint";

export type ConnectionState = "connecting" | "synced" | "local" | "offline" | "reconnecting" | "quota" | "linkChanged";

const CONNECTION_TEXT: Record<ConnectionState, string> = {
  connecting: "Connecting…",
  synced: "Synced",
  local: "Saved on this device",
  offline: "Offline — changes will sync",
  reconnecting: "Reconnecting…",
  quota: "Server limit reached — try again after 00:00 UTC",
  linkChanged: "This link no longer works — ask for the new link",
};

/** Always a text state; the marker only reinforces it. The sync code must match on both screens. */
export function ConnectionStatus({ state, syncCode, serverOnly }: { state: ConnectionState; syncCode?: string; serverOnly?: boolean }) {
  return (
    <span className="connstatus" data-state={state}>
      <span className="connstatus-mark" aria-hidden="true" />
      <span>{CONNECTION_TEXT[state]}</span>
      {/* This device's storage didn't open: the project is only on the server. Stays shown (a notice can be replaced by the next one). */}
      {serverOnly && <span {...hint("Not saved on this device", "its storage didn't open; the project is on the server")}>· Not saved on this device</span>}
      {syncCode && (
        <span
          className="connstatus-code num"
          {...hint(`Sync code ${syncCode}`, "should match on both screens when nobody is editing")}
        >
          {syncCode}
        </span>
      )}
    </span>
  );
}

export type PresenceState = "live" | "playing" | "reconnecting" | "away";
const PRESENCE_TEXT: Record<PresenceState, string> = {
  live: "Live",
  playing: "Playing",
  reconnecting: "Reconnecting",
  away: "Away",
};

/** A collaborator: initials in a ring of their colour, name, and state. Click to follow. */
export function PresenceChip(props: {
  name: string;
  color: string;
  state: PresenceState;
  following?: boolean;
  /** The panel they are in ("Mixer"), when known. */
  where?: string | null;
  onFollow: () => void;
}) {
  const initials = props.name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <button
      className="presencechip"
      style={{ "--person": props.color } as CSSProperties}
      data-state={props.state}
      aria-pressed={props.following}
      onClick={props.onFollow}
      {...hint(
        `${props.name} · ${PRESENCE_TEXT[props.state]}${props.where ? ` · in ${props.where}` : ""}`,
        props.following ? "click or Esc to stop following" : "click to follow",
      )}
    >
      <span className="presencechip-ring">{initials}</span>
      <span className="presencechip-name">{props.name}</span>
      <span className="presencechip-state">{PRESENCE_TEXT[props.state]}</span>
      {props.where && <span className="presencechip-where">in {props.where}</span>}
    </button>
  );
}

/** Song position as bars.beats.ticks on the display surface. Not editable. */
export function PositionReadout({ tick, ppq }: { tick: number; ppq: number }) {
  const bar = Math.floor(tick / (ppq * 4)) + 1;
  const beat = Math.floor(tick / ppq) % 4 + 1;
  const sub = Math.floor(tick % ppq);
  const text = `${String(bar).padStart(2, "0")}.${beat}.${String(sub).padStart(3, "0")}`;
  return (
    <span className="readout num" role="timer" aria-label={`Position bar ${bar}, beat ${beat}`} {...hint(`Position · ${text}`, "bar.beat.tick")}>
      {text}
    </span>
  );
}
