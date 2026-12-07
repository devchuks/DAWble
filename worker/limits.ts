/**
 * Per-address limits (cross-check finding 33): how many projects one internet address may create
 * an hour, and how many bytes of samples it may upload a day. One small Durable Object per address
 * keeps the counts; it holds nothing else. DAWble is on Cloudflare's free plan, so one address
 * using it all up would stop everyone.
 */
import { DurableObject } from "cloudflare:workers";

export const ADDRESS_LIMITS = {
  /** New projects per address per hour. */
  roomsPerHour: 30,
  /** Sample bytes uploaded per address per day. */
  uploadBytesPerDay: 500 * 1024 * 1024,
} as const;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export class AddressLimits extends DurableObject {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS uses (kind TEXT, at INTEGER, amount INTEGER)");
  }

  /**
   * Counts `amount` of `kind` now, if that stays within the limit over its window; returns whether
   * it did. Old rows are dropped as it goes.
   */
  take(kind: "room" | "upload", amount: number): boolean {
    const now = Date.now();
    const window = kind === "room" ? HOUR : DAY;
    const limit = kind === "room" ? ADDRESS_LIMITS.roomsPerHour : ADDRESS_LIMITS.uploadBytesPerDay;
    const sql = this.ctx.storage.sql;
    sql.exec("DELETE FROM uses WHERE at < ?", now - DAY);
    const used = Number([...sql.exec<{ total: number | null }>("SELECT SUM(amount) AS total FROM uses WHERE kind = ? AND at >= ?", kind, now - window)][0]?.total ?? 0);
    if (used + amount > limit) return false;
    sql.exec("INSERT INTO uses (kind, at, amount) VALUES (?, ?, ?)", kind, now, amount);
    return true;
  }
}

/**
 * Takes from the address's allowance. Requests with no address (local development and tests;
 * Cloudflare always sets CF-Connecting-IP in production, also through Pages) aren't limited.
 */
export async function withinAddressLimit(
  ns: DurableObjectNamespace<AddressLimits> | undefined,
  request: Request,
  kind: "room" | "upload",
  amount: number,
): Promise<boolean> {
  const address = request.headers.get("CF-Connecting-IP");
  if (!address || !ns) return true;
  return ns.get(ns.idFromName(address)).take(kind, amount);
}
