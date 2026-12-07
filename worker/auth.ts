/**
 * Invite secrets and session tokens (docs/05-server.md#invite-links).
 * - The invite secret (128 bits) lives only in the link's #fragment and the browser; the room
 *   stores its SHA-256 hash.
 * - A session token is an HMAC over room|role|expiry, valid for 5 minutes, checked in the
 *   Worker before any room object wakes.
 */
const enc = new TextEncoder();

export const TOKEN_TTL_MS = 5 * 60 * 1000;

export type Role = "edit";

export interface TokenPayload {
  readonly room: string;
  readonly role: Role;
  readonly exp: number;
  /**
   * The invite link's generation when the token was made (cross-check finding 36: a link could
   * never be changed). Making a new link raises it; the room refuses tokens of an older one.
   * Absent on tokens made before 30 Nov 2026: generation 1.
   */
  readonly gen?: number;
}

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const fromB64url = (text: string) => {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

export function randomSecret(bytes = 16): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

/** Compares without leaking how many characters matched. */
export function sameString(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string) {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, key);
  }
  return key;
}

export async function signToken(secret: string, payload: TokenPayload): Promise<string> {
  const body = enc.encode(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), body));
  return `${b64url(body)}.${b64url(sig)}`;
}

/** Returns the payload if the token is genuine, unexpired and for this room; otherwise null. */
export async function verifyToken(secret: string, token: string | null, room: string, now: number) {
  if (!token || token.length > 1024) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    const bodyBytes = fromB64url(body);
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), fromB64url(sig), bodyBytes);
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(bodyBytes)) as TokenPayload;
    if (payload.room !== room || payload.role !== "edit" || !(payload.exp > now)) return null;
    return payload;
  } catch {
    return null;
  }
}
