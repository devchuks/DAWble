/**
 * Cross-check finding 48: tokens are renewed by how long they last from when they arrived, not by
 * comparing the server's expiry with this computer's clock (which may be minutes off).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renewAt, tokenSource, type Session } from "./session";

const SERVER_NOW = 1_800_000_000_000;
const TTL = 5 * 60_000;
let issued = 0;
const fetchSession = vi.fn(async () => {
  issued++;
  return new Response(JSON.stringify({ token: `t${issued}`, epoch: 1, exp: SERVER_NOW + TTL, ttl: TTL }), { status: 200 });
});

afterEach(() => {
  vi.unstubAllGlobals();
  issued = 0;
});

describe("session tokens", () => {
  it("renew a minute before their lifetime runs out, counted from arrival on this clock", () => {
    const s: Session = { token: "t", epoch: 1, exp: SERVER_NOW + TTL, ttl: TTL };
    const slowClock = SERVER_NOW - 10 * 60_000; // ten minutes behind the server
    expect(renewAt(s, slowClock)).toBe(slowClock + TTL - 60_000);
  });

  it("a computer 10 minutes slow still gets a new token before the old one expires", async () => {
    vi.stubGlobal("fetch", fetchSession);
    let clock = SERVER_NOW - 10 * 60_000;
    const first: Session = { token: "t0", epoch: 1, exp: SERVER_NOW + TTL, ttl: TTL };
    const get = tokenSource("room", "secret", first, () => clock);
    expect(await get()).toBe("t0");
    clock += TTL - 2 * 60_000; // 3 minutes in: still fine
    expect(await get()).toBe("t0");
    clock += 90_000; // 4.5 minutes in: inside the last minute, renewed
    expect(await get()).toBe("t1");
    // With the old rule (exp against this clock) it would have kept "t0" for ten more minutes.
    expect(first.exp - clock).toBeGreaterThan(60_000);
  });

  it("fresh() gets a new token at once (after a 401)", async () => {
    vi.stubGlobal("fetch", fetchSession);
    const get = tokenSource("room", "secret", { token: "t0", epoch: 1, exp: SERVER_NOW + TTL, ttl: TTL }, () => SERVER_NOW);
    expect(await get.fresh()).toBe("t1");
    expect(await get()).toBe("t1");
  });
});
