/**
 * Shared projects opened in this browser, for the start page's list.
 *
 * Kept in localStorage, which browsers keep separately for each address: a project opened at
 * localhost isn't listed at 192.168.x.x, and the other way round. Opening a project needs its
 * invite key, which session.ts stores per project (dawble:secret:<id>); this list only adds when
 * you last opened it and who you worked with.
 */
const KEY = "dawble:rooms";
const SECRET_PREFIX = "dawble:secret:";
const MAX = 50;

export interface RecentRoom {
  readonly roomId: string;
  readonly name?: string;
  /** ms since epoch; 0 if unknown (opened before this list existed). */
  readonly lastOpened: number;
  /** Partners' names seen in this project, most recent first. */
  readonly people: readonly string[];
}

function read(): RecentRoom[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((r: Partial<RecentRoom>) =>
      typeof r?.roomId === "string"
        ? [{ roomId: r.roomId, name: typeof r.name === "string" ? r.name : undefined, lastOpened: Number(r.lastOpened) || 0, people: Array.isArray(r.people) ? r.people.filter((p) => typeof p === "string").slice(0, 8) : [] }]
        : [],
    );
  } catch {
    return [];
  }
}

function write(rooms: RecentRoom[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(rooms.slice(0, MAX)));
  } catch {
    /* storage unavailable: the list just isn't kept */
  }
}

/** Projects this browser can open (it has their key), most recently opened first. */
export function loadRecent(): RecentRoom[] {
  const listed = read();
  const ids = new Set(listed.map((r) => r.roomId));
  const keyed = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(SECRET_PREFIX)) keyed.add(k.slice(SECRET_PREFIX.length));
    }
  } catch {
    return [];
  }
  // Projects opened before the list existed still have a key: list them too.
  for (const id of keyed) if (!ids.has(id)) listed.push({ roomId: id, lastOpened: 0, people: [] });
  return listed.filter((r) => keyed.has(r.roomId)).sort((a, b) => b.lastOpened - a.lastOpened);
}

export function touchRecent(roomId: string) {
  const rooms = read();
  const old = rooms.find((r) => r.roomId === roomId);
  write([{ roomId, name: old?.name, lastOpened: Date.now(), people: old?.people ?? [] }, ...rooms.filter((r) => r.roomId !== roomId)]);
}

export function noteProjectName(roomId: string, name: string | null) {
  const rooms = read();
  const i = rooms.findIndex((r) => r.roomId === roomId);
  const old = rooms[i];
  if (!old || (old.name ?? null) === name) return;
  rooms[i] = { ...old, name: name ?? undefined };
  write(rooms);
}

export function notePeople(roomId: string, names: readonly string[]) {
  if (!names.length) return;
  const rooms = read();
  const i = rooms.findIndex((r) => r.roomId === roomId);
  if (i < 0) return;
  const old = rooms[i]!;
  const people = [...new Set([...names, ...old.people])].slice(0, 8);
  if (people.join("\n") === old.people.join("\n")) return;
  rooms[i] = { ...old, people };
  write(rooms);
}

/** Removes a project from this browser's list and forgets its key. The project itself stays. */
export function forgetRecent(roomId: string) {
  write(read().filter((r) => r.roomId !== roomId));
  try {
    localStorage.removeItem(SECRET_PREFIX + roomId);
  } catch {
    /* nothing to forget */
  }
}
