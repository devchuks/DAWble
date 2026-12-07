/**
 * The DAWble Worker: static app (served by the assets binding), API and sync routes.
 * See docs/05-server.md#routes-one-worker.
 */
import { getServerByName, routePartykitRequest } from "partyserver";
import { nanoid } from "nanoid";
import { TOKEN_TTL_MS, signToken, verifyToken } from "./auth";
import type { Env } from "./room";
import { SAMPLE_MAX_BYTES } from "../shared/audioFile";

export { DawbleRoom } from "./room";
export { AddressLimits } from "./limits";
import { ADDRESS_LIMITS, withinAddressLimit } from "./limits";

const ROOM_ID = /^[A-Za-z0-9_-]{12}$/;
/** The token's invite-link generation, for the room to check (it refuses an older link's tokens). */
const genHeader = (payload: { gen?: number }) => ({ "x-dawble-gen": String(payload.gen ?? 1) });
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** Same origin as the request, plus any configured in ALLOWED_ORIGINS. */
function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  const allowed = new Set(env.ALLOWED_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean));
  allowed.add(new URL(request.url).origin);
  return allowed.has(origin);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Server clock for play-together: both browsers measure their offset to it (src/collab/clock.ts).
    // Inside a Worker, Date.now() is the time the request arrived.
    if (url.pathname === "/api/time" && request.method === "GET") return json({ now: Date.now() });

    if (url.pathname === "/api/rooms" && request.method === "POST") {
      if (!originAllowed(request, env)) return json({ error: "origin not allowed" }, 403);
      if (!(await withinAddressLimit(env.AddressLimits, request, "room", 1)))
        return json({ error: `more than ${ADDRESS_LIMITS.roomsPerHour} new projects from this address in an hour` }, 429);
      const roomId = nanoid(12);
      const room = await getServerByName(env.DawbleRoom, roomId);
      const res = await room.fetch(new Request("https://room/create", { method: "POST", body: request.body }));
      if (!res.ok) return json(await res.json(), res.status);
      const { secret, epoch } = (await res.json()) as { secret: string; epoch: number };
      return json({ roomId, secret, epoch });
    }

    const session = url.pathname.match(/^\/api\/rooms\/([^/]+)\/session$/);
    if (session && request.method === "POST") {
      const roomId = session[1]!;
      if (!ROOM_ID.test(roomId)) return json({ error: "no such project" }, 404);
      if (!originAllowed(request, env)) return json({ error: "origin not allowed" }, 403);
      const room = await getServerByName(env.DawbleRoom, roomId);
      const res = await room.fetch(new Request("https://room/session", { method: "POST", body: request.body }));
      if (!res.ok) return json(await res.json(), res.status);
      const { role, epoch, gen } = (await res.json()) as { role: "edit"; epoch: number; gen: number };
      const exp = Date.now() + TOKEN_TTL_MS;
      // `ttl` too: how long the token lasts from now, so browsers don't compare `exp` (server time)
      // with their own clock, which may be minutes off (cross-check finding 48).
      return json({ token: await signToken(env.TOKEN_SECRET, { room: roomId, role, exp, gen }), epoch, exp, ttl: TOKEN_TTL_MS });
    }

    // A new invite link (finding 36): the old one stops working, and everyone on it is disconnected.
    const rotate = url.pathname.match(/^\/api\/rooms\/([^/]+)\/rotate$/);
    if (rotate && request.method === "POST") {
      const roomId = rotate[1]!;
      if (!ROOM_ID.test(roomId)) return json({ error: "no such project" }, 404);
      if (!originAllowed(request, env)) return json({ error: "origin not allowed" }, 403);
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
      const payload = await verifyToken(env.TOKEN_SECRET, token, roomId, Date.now());
      if (!payload) return json({ error: "invalid or expired session" }, 401);
      const room = await getServerByName(env.DawbleRoom, roomId);
      const res = await room.fetch(new Request("https://room/rotate", { method: "POST", headers: genHeader(payload) }));
      return new Response(res.body, { status: res.status, headers: { ...NO_STORE, "Content-Type": "application/json" } });
    }

    // Backups: list them (GET), or restore one (POST {at}). Same session token as samples.
    const backups = url.pathname.match(/^\/api\/rooms\/([^/]+)\/(backups|restore)$/);
    if (backups && ((backups[2] === "backups" && request.method === "GET") || (backups[2] === "restore" && request.method === "POST"))) {
      const [, roomId, what] = backups;
      if (!ROOM_ID.test(roomId!)) return json({ error: "no such project" }, 404);
      if (request.method === "POST" && !originAllowed(request, env)) return json({ error: "origin not allowed" }, 403);
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
      const payload = await verifyToken(env.TOKEN_SECRET, token, roomId!, Date.now());
      if (!payload) return json({ error: "invalid or expired session" }, 401);
      const room = await getServerByName(env.DawbleRoom, roomId!);
      const res = await room.fetch(
        what === "backups"
          ? new Request("https://room/backups", { headers: genHeader(payload) })
          : new Request("https://room/restore", { method: "POST", body: await request.text(), headers: genHeader(payload) }),
      );
      return new Response(res.body, { status: res.status, headers: { ...NO_STORE, "Content-Type": "application/json" } });
    }

    // Samples: upload (PUT) and download (GET), with the session token in a header so it never
    // lands in a URL or a log.
    const sample = url.pathname.match(/^\/api\/rooms\/([^/]+)\/samples(?:\/([0-9a-f]{64}))?$/);
    if (sample && (request.method === "PUT" || request.method === "GET")) {
      const [, roomId, id] = sample;
      if (!ROOM_ID.test(roomId!)) return json({ error: "no such project" }, 404);
      if (request.method === "PUT" && !originAllowed(request, env)) return json({ error: "origin not allowed" }, 403);
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
      const payload = await verifyToken(env.TOKEN_SECRET, token, roomId!, Date.now());
      if (!payload) return json({ error: "invalid or expired session" }, 401);
      if (request.method === "PUT") {
        // The size must be declared up front, so an oversized upload is refused before it is read (finding 33).
        const length = Number(request.headers.get("Content-Length") ?? NaN);
        if (!Number.isFinite(length)) return json({ error: "size missing" }, 411);
        if (length > SAMPLE_MAX_BYTES) return json({ error: "file over 10 MB" }, 413);
        if (!(await withinAddressLimit(env.AddressLimits, request, "upload", length)))
          return json({ error: "this address has uploaded its 500 MB for today" }, 429);
      }
      const room = await getServerByName(env.DawbleRoom, roomId!);
      if (request.method === "PUT") return room.fetch(new Request("https://room/sample", { method: "PUT", body: request.body, headers: genHeader(payload) }));
      if (!id) return json({ error: "no such sample" }, 404);
      return room.fetch(new Request(`https://room/sample/${id}`, { headers: genHeader(payload) }));
    }

    if (url.pathname.startsWith("/parties/")) {
      const routed = await routePartykitRequest(request, env, {
        // Runs in the Worker before the room object wakes: reject cheaply.
        onBeforeConnect: async (req, lobby) => {
          if (!ROOM_ID.test(lobby.name)) return new Response("No such project", { status: 404 });
          if (!originAllowed(req, env)) return new Response("Origin not allowed", { status: 403 });
          const payload = await verifyToken(env.TOKEN_SECRET, new URL(req.url).searchParams.get("t"), lobby.name, Date.now());
          if (!payload) return new Response("Invalid or expired session", { status: 401 });
          const forwarded = new Request(req);
          forwarded.headers.set("x-dawble-role", payload.role);
          forwarded.headers.set("x-dawble-gen", String(payload.gen ?? 1));
          return forwarded;
        },
        // Plain HTTP to /parties/* never reaches a room.
        onBeforeRequest: () => new Response("Not found", { status: 404 }),
      });
      return routed ?? new Response("Not found", { status: 404 });
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
