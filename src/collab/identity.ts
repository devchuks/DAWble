/** Your name and presence colour, remembered on this browser until you change them. */
import { nanoid } from "nanoid";
import { PRESENCE_COLORS, RENAMED_COLORS, cleanName, type PresenceColor } from "../../shared/presence";

export interface Identity {
  readonly id: string;
  readonly name: string;
  readonly color: PresenceColor;
}

const KEY = "dawble:user";

export function loadIdentity(): Identity | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Identity> | null;
    if (!raw?.id || !raw.name) return null;
    const color = typeof raw.color === "string" ? (RENAMED_COLORS[raw.color] ?? raw.color) : "";
    return {
      id: raw.id,
      name: cleanName(raw.name),
      color: PRESENCE_COLORS.includes(color as PresenceColor) ? (color as PresenceColor) : "pr-cyan",
    };
  } catch {
    return null;
  }
}

export function saveIdentity(name: string, color: PresenceColor): Identity {
  const identity: Identity = { id: loadIdentity()?.id ?? nanoid(12), name: cleanName(name), color };
  try {
    localStorage.setItem(KEY, JSON.stringify(identity));
  } catch {
    /* storage unavailable: asked again next time */
  }
  return identity;
}
