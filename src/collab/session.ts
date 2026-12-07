/**
 * Room links and session tokens, browser side (docs/05-server.md#invite-links).
 * The invite secret comes from the link's #fragment, which browsers never send to servers,
 * and is kept in this browser so the link works again without the fragment.
 */
const SECRET_KEY = (roomId: string) => `dawble:secret:${roomId}`;
const ROOM_ID = /^[A-Za-z0-9_-]{12}$/;

export class SessionError extends Error {
  constructor(
    readonly kind: "gone" | "forbidden" | "network" | "invalid",
    message: string,
  ) {
    super(message);
  }
}

const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage unavailable: the link fragment is still needed next time */
    }
  },
};

export const isRoomId = (id: string) => ROOM_ID.test(id);

/** Reads `#k=` from the address bar, stores it, and removes it so it can't leak from there. */
export function takeSecretFromUrl(roomId: string): string | null {
  const match = location.hash.match(/(?:^#|&)k=([A-Za-z0-9_-]{10,64})/);
  if (match) {
    storage.set(SECRET_KEY(roomId), match[1]!);
    history.replaceState(null, "", location.pathname + location.search);
  }
  return storage.get(SECRET_KEY(roomId));
}

/** This browser's invite secret for a room (the newest, after a new link was made here). */
export const secretOf = (roomId: string) => storage.get(SECRET_KEY(roomId));

/**
 * Makes a new invite link (cross-check finding 36): the server makes a new secret and the old link
 * stops working; everyone on it is disconnected. Keeps the new secret here. Throws SessionError.
 */
export async function rotateSecret(roomId: string, token: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${roomId}/rotate`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  } catch {
    throw new SessionError("network", "Could not reach the server.");
  }
  if (!res.ok) throw new SessionError(res.status === 401 ? "forbidden" : "network", `The server refused a new link (${res.status}).`);
  const { secret } = (await res.json()) as { secret: string };
  storage.set(SECRET_KEY(roomId), secret);
  return secret;
}

export function inviteLink(roomId: string): string | null {
  const secret = storage.get(SECRET_KEY(roomId));
  return secret ? `${location.origin}/p/${roomId}#k=${secret}` : null;
}

/** Creates a project on the server, optionally seeded with an existing project's content. */
export async function createRoom(content?: Uint8Array): Promise<{ roomId: string; secret: string }> {
  let res: Response;
  try {
    res = await fetch("/api/rooms", {
      method: "POST",
      body: content ? new Blob([content.slice()]) : null,
      headers: content ? { "Content-Type": "application/octet-stream" } : {},
    });
  } catch {
    throw new SessionError("network", "Could not reach the server.");
  }
  if (!res.ok) throw new SessionError("invalid", `The server refused to create the project (${res.status}).`);
  const { roomId, secret } = (await res.json()) as { roomId: string; secret: string };
  storage.set(SECRET_KEY(roomId), secret);
  return { roomId, secret };
}

export interface Session {
  readonly token: string;
  readonly epoch: number;
  /** Expiry in server time (for the record; not compared with this computer's clock). */
  readonly exp: number;
  /** How long the token lasts, in ms, from when the server made it (older servers: absent). */
  readonly ttl?: number;
}

/** A session and when this browser should renew it, by its own clock. */
interface Held {
  readonly session: Session;
  readonly renewAt: number;
}
const RENEW_BEFORE_MS = 60_000;
/** When to renew: a minute before the token's lifetime runs out, counted from when it arrived. */
export const renewAt = (s: Session, receivedAt: number) =>
  s.ttl !== undefined ? receivedAt + s.ttl - RENEW_BEFORE_MS : s.exp - RENEW_BEFORE_MS;

/** Swaps the invite secret for a short-lived token. Throws SessionError on refusal. */
export async function startSession(roomId: string, secret: string): Promise<Session> {
  let res: Response;
  try {
    res = await fetch(`/api/rooms/${roomId}/session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret }),
    });
  } catch {
    throw new SessionError("network", "Could not reach the server.");
  }
  if (res.status === 404) throw new SessionError("gone", "This project does not exist.");
  if (res.status === 403) throw new SessionError("forbidden", "This link no longer works. Ask for a new link.");
  if (!res.ok) throw new SessionError("network", `The server returned ${res.status}.`);
  return (await res.json()) as Session;
}

/**
 * Keeps a fresh token for reconnects and sample uploads: reuses the current one until a minute
 * before it runs out, counted by this computer's clock from when it arrived (a computer whose
 * clock is minutes off used stale tokens: cross-check finding 48). `fresh()` forces a new one
 * (after a 401).
 */
export function tokenSource(roomId: string, secret: string | (() => string), first: Session, now: () => number = Date.now) {
  let held: Held = { session: first, renewAt: renewAt(first, now()) };
  const renew = async () => {
    // Read each time: a new invite link made here replaces the secret (finding 36).
    const session = await startSession(roomId, typeof secret === "function" ? secret() : secret);
    held = { session, renewAt: renewAt(session, now()) };
    return session.token;
  };
  const get = async () => (now() >= held.renewAt ? renew() : held.session.token);
  return Object.assign(get, { fresh: renew });
}
