/**
 * Transport controls, including play-together mode (docs/04-collaboration.md#play-together).
 *
 * Alone, or when not linked, Play/Pause/Stop/seek only touch your own engine.
 * Linked, every transport command is also sent to the partner as a cue with a start time on the
 * server's clock, a little in the future, so both screens hear the same tick at the same moment.
 * A cue that arrives late still lines up: the engine joins in phase.
 *
 * What plays is the current Program: the selected pattern (Pattern mode) or the song (Song mode).
 * A cue says which, so a partner's Play in Song mode switches you to Song mode too.
 */
import { useCallback, useEffect, useRef } from "react";
import { PPQ } from "../../shared/schema";
import type { Presence } from "../../shared/presence";
import { engine } from "../audio/engine";
import { patternProgram, type Program } from "../audio/program";
import { serverNow, syncClock, toLocal } from "../collab/clock";
import type { Peer, PresenceClient } from "../collab/presence";
import type { ProjectStore } from "../collab/store";
import { announce } from "../ui/hint";

/** How far ahead a shared start is scheduled, so the cue reaches the partner first. */
const LEAD_MS = 300;

type Cue = NonNullable<Presence["cue"]>;
export type PlayMode = "pattern" | "song";

export function useTransportControls(opts: {
  presence: PresenceClient | undefined;
  peers: readonly Peer[];
  /** What Play plays now: the selected pattern or the song, by mode. */
  program: Program | undefined;
  bpm: number;
  store: ProjectStore;
  /** Selects a pattern on this screen (a partner's Play can switch what plays). */
  selectPattern: (id: string) => void;
  /** Switches Pattern/Song mode on this screen (for a partner's cue). */
  setMode: (mode: PlayMode) => void;
  /** The song as it is now (for a partner's Song-mode cue, before this screen has switched). */
  songProgram: () => Program;
}) {
  const { presence, peers, program, bpm, store, selectPattern, setMode, songProgram } = opts;
  const linked = presence?.linkedPeer(peers);
  const latest = useRef({ linked, program, bpm });
  latest.current = { linked, program, bpm };

  const send = useCallback(
    (cue: Omit<Cue, "seq" | "patternId" | "song">, program?: Program) => {
      const p = program ?? latest.current.program;
      if (latest.current.linked)
        presence?.sendCue({ ...cue, song: p?.kind === "song", patternId: p?.kind === "pattern" ? p.id : null });
    },
    [presence],
  );

  /** The heard position LEAD_MS from now, for a cue that starts the partner in step with us. */
  const ahead = (b: number) => {
    const loop = latest.current.program?.loopTicks ?? engine.loopTicks();
    const pos = engine.positionTick() ?? 0;
    return (pos + (LEAD_MS / 1000) * (b / 60) * PPQ) % loop;
  };

  /** Plays what the mode selects, or `override` (e.g. the Piano Roll's own pattern). */
  const play = useCallback((override?: Program) => {
    const { program: current, bpm: b, linked: l } = latest.current;
    const p = override ?? current;
    if (!p) return;
    if (!l) {
      void engine.play(p, b);
      return;
    }
    const t = engine.transport;
    const paused = t.state === "paused" && (p.kind === "song" ? t.song : t.patternId === p.id);
    const from = paused ? (engine.positionTick() ?? 0) : 0;
    const at = serverNow() + LEAD_MS;
    send({ action: "play", tick: from, at, bpm: b }, p);
    lastCue.current = { tick: from, at, bpm: b };
    void engine.play(p, b, { tick: from, perf: toLocal(at) });
  }, [send]);

  const pause = useCallback(() => {
    engine.pause();
    send({ action: "pause", tick: engine.positionTick() ?? 0, at: serverNow(), bpm: latest.current.bpm });
  }, [send]);

  const stop = useCallback(() => {
    engine.stop();
    send({ action: "stop", tick: 0, at: serverNow(), bpm: latest.current.bpm });
  }, [send]);

  /** Play/Pause button. */
  const togglePlay = useCallback(() => (engine.playing ? pause() : play()), [pause, play]);
  /** Space: FL-style play and stop (back to the start). */
  const playStop = useCallback(() => (engine.playing ? stop() : play()), [stop, play]);

  const seek = useCallback(
    (tick: number, final: boolean) => {
      engine.seek(tick);
      if (!final) return;
      const b = latest.current.bpm;
      if (engine.playing) send({ action: "seek", tick: ahead(b), at: serverNow() + LEAD_MS, bpm: b });
      else send({ action: "seek", tick, at: serverNow(), bpm: b });
    },
    [send],
  );

  /**
   * The last shared start (tick at a server time): both screens keep to it. While linked and
   * playing, the clock is re-measured every 45 s and playback is checked against it every 30 s,
   * re-timed smoothly when it is more than 5 ms out (cross-check finding 30: the clock was synced
   * once, and two devices drifted into a flam after a few minutes).
   */
  const lastCue = useRef<{ tick: number; at: number; bpm: number } | null>(null);
  useEffect(() => {
    if (!linked) return;
    const resync = window.setInterval(() => void syncClock(), 45_000);
    const check = window.setInterval(() => {
      const cue = lastCue.current;
      const { program: p, bpm: b } = latest.current;
      if (!cue || !p || !engine.playing || Math.abs(cue.bpm - b) > 1e-6) return;
      const at = serverNow() + LEAD_MS;
      const tick = cue.tick + ((at - cue.at) / 1000) * (b / 60) * PPQ;
      const start = p.start ?? 0;
      void engine.retime(p, b, { tick: start + (((tick - start) % p.loopTicks) + p.loopTicks) % p.loopTicks, perf: toLocal(at) });
    }, 30_000);
    return () => {
      clearInterval(resync);
      clearInterval(check);
    };
  }, [linked]);

  // Linked and playing: switching pattern, mode or tempo here re-cues the partner so you stay in step.
  const fromCue = useRef(false);
  useEffect(() => {
    if (fromCue.current) {
      fromCue.current = false;
      return;
    }
    if (!latest.current.linked || !engine.playing || !program) return;
    // After the engine has applied the change (its own effect runs first).
    const timer = setTimeout(() => {
      const b = latest.current.bpm;
      const tick = ahead(b);
      const at = serverNow() + LEAD_MS;
      send({ action: "play", tick, at, bpm: b });
      lastCue.current = { tick, at, bpm: b };
    }, 0);
    return () => clearTimeout(timer);
    // Only on a pattern, mode or tempo change made here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [program?.id, bpm]);

  // Applying the partner's cues.
  useEffect(() => {
    if (!presence) return;
    presence.onCue = (cue) => {
      const apply = () => {
        let p: Program | undefined;
        if (cue.song) p = songProgram();
        else {
          const pattern = (cue.patternId ? store.pattern(cue.patternId) : undefined) ?? undefined;
          if (pattern && pattern.deleted === null) p = patternProgram(pattern, store.get().swing);
          else if (latest.current.program?.kind === "pattern") p = latest.current.program;
        }
        if (!p) return;
        if (cue.action === "stop") engine.stop();
        else if (cue.action === "pause") {
          engine.pause();
          engine.seek(cue.tick);
        } else if (cue.action === "seek" && !engine.playing) engine.seek(cue.tick);
        else {
          if (p.id !== latest.current.program?.id) {
            fromCue.current = true;
            if (p.kind === "song") setMode("song");
            else {
              setMode("pattern");
              selectPattern(p.id);
            }
          }
          lastCue.current = { tick: cue.tick, at: cue.at, bpm: cue.bpm };
          // Already playing it: re-timed without stopping what sounds (a tempo nudge no longer cuts
          // a partner's pad tails); otherwise started.
          void engine.retime(p, cue.bpm, { tick: cue.tick, perf: toLocal(cue.at) });
        }
      };
      // A tempo change and its cue travel separately; wait (briefly) for the tempo to arrive so
      // the engine isn't re-timed by it after starting in step.
      if (Math.abs(store.get().bpm - cue.bpm) < 1e-6) return apply();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        off();
        clearTimeout(timer);
        apply();
      };
      const off = store.subscribe(() => {
        if (Math.abs(store.get().bpm - cue.bpm) < 1e-6) finish();
      });
      const timer = setTimeout(finish, 1500);
    };
    presence.onLink = (event, name) => {
      if (event === "started") {
        void syncClock();
        announce({ text: `Playing together with ${name}. Play, pause, stop and the playhead are shared.` });
      } else if (event === "declined") announce({ text: `${name} declined playing together.` });
      else if (event === "ended") announce({ text: `Stopped playing together with ${name}.` });
    };
    return () => {
      presence.onCue = null;
      presence.onLink = null;
    };
  }, [presence, store, selectPattern, setMode, songProgram]);

  /** Ask, accept, decline or end. Each is a click, which also unlocks audio for cued starts. */
  const together = {
    linked,
    invitation: presence?.invitation(peers),
    asking: presence?.self.link?.state === "ask" ? peers.find((p) => p.presence.user.id === presence.self.link?.with) : undefined,
    ask: (peer: Peer) => {
      void engine.unlock();
      void syncClock();
      presence?.askLink(peer.presence.user.id);
    },
    accept: (peer: Peer) => {
      void engine.unlock();
      void syncClock();
      presence?.acceptLink(peer.presence.user.id);
    },
    decline: (peer: Peer) => presence?.declineLink(peer.presence.user.id),
    end: () => {
      presence?.endLink();
      if (linked) announce({ text: `Stopped playing together with ${linked.presence.user.name}.` });
    },
  };

  return { play, pause, stop, togglePlay, playStop, seek, together };
}
