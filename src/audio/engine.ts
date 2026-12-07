/**
 * Audio engine: look-ahead scheduler over the shared notes (docs/06-audio-engine.md). It is the
 * facade the app talks to; the graph is in mixer.ts, turning a note into a voice in booking.ts,
 * offline rendering in render.ts, and the instruments in devices/.
 *
 * It plays a Program (src/audio/program.ts): one pattern looping (Pattern mode) or the whole
 * Arrangement looping (Song mode). Each channel has its own strip: mute/solo, then volume, then
 * pan, then the master and limiter. Volume, pan and tuning come from the shared channel settings.
 *
 * Every 25 ms (Worker clock) it books note starts up to 120 ms ahead on the AudioContext clock.
 * Notes can change underneath it at any moment (your edits and your partner's):
 * - every booked voice is recorded under "epoch:noteId@loop", so nothing is booked twice;
 * - on a change, voices that haven't started are cancelled and the window is rescanned, so a
 *   note added just ahead of the playhead is heard now, not a loop later;
 * - sounding voices of deleted or changed notes fade out instead of cutting off;
 * - tempo and length changes start a new time line from the current position (no jumps).
 */
import { STEP_TICKS, SWING_MAX_TICKS, type ChannelIndex, type ChannelInfo, type MixerTrack, type Note } from "../../shared/schema";
import { readChannels, sameNote } from "../../shared/sanitize";
import type { VoiceHandle } from "./devices";
import { sameAudioEvent, type AudioEvent, type Program } from "./program";
import { loopPosition, occurrencesIn, reanchor, tickAt, ticksPerSecond, timeAt, type Anchor } from "./timeline";
import { encodeWav, type WavFormat } from "./wav";
import { Mixer, type Level } from "./mixer";
import { bookAudio, bookNote, prepareAudioClip, type BookingContext } from "./booking";
import { RENDER_RATE, renderProgram } from "./render";
import { automationAt } from "./automation";
import { samples } from "../samples/browser";
import { loadDsp } from "./dsp/load";

/**
 * How far ahead notes are booked. A main-thread stall longer than this drops notes (they are never
 * played late), so it is generous; edits don't wait for it, because a change cancels and re-books
 * at once (rescan). Was 0.12 s until 28 Nov 2026 (cross-check finding 11).
 */
const LOOKAHEAD_S = 0.2;
const START_DELAY_S = 0.05;
/**
 * How far ahead live automation aims, each scheduler tick: a little more than the tick (25 ms) so
 * ramps join end to end without a flat step between them.
 */
const AUTOMATION_AHEAD_S = 0.03;
/** Margin used when re-anchoring or rescanning, so nothing is booked in the past. */
const MARGIN_S = 0.005;
/**
 * Output latency above this is not believed. Headless Chrome and a hidden desktop-app pane
 * report a figure that grows with the clock (equal to currentTime, or 10 s), which froze the
 * playhead at the start (27 Nov 2026). Real devices, Bluetooth included, stay well under it.
 */
const MAX_OUTPUT_LATENCY_S = 0.4;
/**
 * How long from scheduling to hearing: the device's output latency plus the context's own base
 * latency (cross-check finding 30: only the output latency was counted, so two devices with
 * different buffers played a little apart).
 */
const outputLatency = (ctx: AudioContext) =>
  Math.min(MAX_OUTPUT_LATENCY_S, Math.max(0, (ctx.outputLatency || 0) + (ctx.baseLatency || 0)));
interface Booked {
  readonly voice: VoiceHandle;
  readonly noteId: string;
  /** The note played, or null for an audio clip. */
  readonly note: Note | null;
  /** The audio clip played, for an audio clip. */
  readonly audio?: AudioEvent;
}

export interface ScheduledEvent {
  readonly key: string;
  readonly ch: number;
  readonly pitch: number;
  readonly when: number;
}

type Listener = () => void;

export interface TransportState {
  readonly state: "playing" | "paused" | "stopped";
  /** The pattern playing or paused (Pattern mode), or null when stopped or in Song mode. */
  readonly patternId: string | null;
  /** The song (Arrangement) is playing or paused. */
  readonly song: boolean;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private mixer: Mixer | null = null;
  private clock: Worker | null = null;
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;

  private program: Program | null = null;
  /** Every channel by id (deleted ones too, flagged); the built-in five until the project arrives. */
  private channels = new Map<ChannelIndex, ChannelInfo>(readChannels([]).map((c) => [c.ch, c]));
  private bpm = 120;
  private anchor: Anchor | null = null;
  private scheduledUntil = 0;
  private epoch = 0;
  private playRequest = 0;
  private readonly booked = new Map<string, Booked>();
  private muted = new Set<number>();
  private solo: number | null = null;
  private readonly listeners = new Set<Listener>();

  /** Where playback was paused (loop tick), or null when stopped or playing. */
  private pausedTick: number | null = null;
  private snapshot: TransportState = { state: "stopped", patternId: null, song: false };

  /** Dev/test log of booked notes, so tests can check scheduling without listening. */
  readonly scheduledEvents: ScheduledEvent[] = [];

  get playing() {
    return this.anchor !== null;
  }

  /** Stable object for React; replaced only when the transport changes. */
  get transport(): TransportState {
    return this.snapshot;
  }

  /**
   * Current tick in the pattern or song: live while playing, frozen while paused, null when
   * stopped. Inside a loop range, the engine counts from the range's start (`program.start`);
   * this adds it back, so callers always see pattern or song ticks. `pausedTick` is kept in those.
   */
  positionTick(): number | null {
    if (this.pausedTick !== null && !this.anchor) return this.pausedTick;
    if (!this.ctx || !this.anchor || !this.program) return null;
    const t = Math.max(this.anchor.time, this.ctx.currentTime - outputLatency(this.ctx));
    return this.offset() + loopPosition(tickAt(this.anchor, t), this.loopTicks());
  }

  /** Where the engine's tick 0 is in the pattern or song (a loop range's start, else 0). */
  private offset() {
    return this.program?.start ?? 0;
  }

  /** Length of what is playing (or would play), in ticks. */
  loopTicks() {
    return this.program?.loopTicks ?? 16 * STEP_TICKS;
  }

  onChange(listener: Listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit() {
    const state = this.anchor ? "playing" : this.pausedTick !== null ? "paused" : "stopped";
    const song = state !== "stopped" && this.program?.kind === "song";
    const patternId = state === "stopped" || song ? null : (this.program?.id ?? null);
    if (state !== this.snapshot.state || patternId !== this.snapshot.patternId || song !== this.snapshot.song)
      this.snapshot = { state, patternId, song };
    this.listeners.forEach((l) => l());
  }

  /** The audio context being made: one promise, so calls during the wait never make a second one. */
  private starting: Promise<AudioContext> | null = null;

  private async context(): Promise<AudioContext> {
    this.starting ??= (async () => {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      // Resume straight away, inside the click that started the sound (autoplay policy).
      ctx.resume().catch(() => this.reportAudio("unavailable"));
      // A headset in call mode can run at 16 kHz: everything sounds dull (finding 24).
      if (ctx.sampleRate < 44100) this.reportAudio("lowRate");
      // A phone call, unplugged headphones or another app taking the device: say so, and carry on
      // in time when it comes back (finding 31).
      ctx.onstatechange = () => {
        const state = ctx.state as AudioContextState | "interrupted";
        if (state === "running") {
          if (this.audioProblem) {
            this.audioProblem = null;
            if (this.anchor) this.rescan(ctx.currentTime);
            this.emit();
          }
        } else if (state === "interrupted" || (state === "suspended" && this.anchor)) this.reportAudio("interrupted");
      };
      // DAWble's compressor, limiter and meters, before the mixer that uses them.
      await loadDsp(ctx);
      this.ctx = ctx;
      this.mixer = new Mixer(ctx);
      this.mixer.applyMixer(this.mixerTracks, this.bpm, 0);
      this.mixer.setTrackMutes(this.mutedTracks, this.soloTrack, 0);
      return ctx;
    })();
    const ctx = await this.starting;
    // Safari can report "interrupted"; treat it like "suspended".
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        this.reportAudio("unavailable");
      }
    }
    return ctx;
  }

  /**
   * Starts the audio system from a user gesture (autoplay policy), so playback can later be
   * started by a network message, as in play-together mode.
   */
  async unlock() {
    await this.context();
  }

  /**
   * Starts playback, from the paused (or seeked) position if there is one, otherwise from the start.
   * Without unlock() first, it must be called from a user gesture.
   *
   * `at` starts playback so that `at.tick` is heard at `at.perf` (a performance.now() time),
   * used to start in time with a partner. If that moment has already passed, playback joins in
   * phase, as if it had started on time.
   */
  async play(program: Program, bpm: number, at?: { tick: number; perf: number }) {
    const request = ++this.playRequest;
    const followsApp = this.program?.id === program.id;
    const ctx = await this.context();
    if (!at && this.mixer && program.audio.length) {
      const booking = this.booking(this.mixer);
      const tick = this.pausedTick ?? 0;
      const horizon = tick + LOOKAHEAD_S * ticksPerSecond(bpm);
      await Promise.allSettled(program.audio
        .filter((ev) => ev.tick < horizon && ev.tick + ev.len > tick)
        .map((ev) => prepareAudioClip(booking, ev, bpm)));
    }
    if (request !== this.playRequest) return;
    if (followsApp) {
      if (this.program?.id !== program.id) return;
      program = this.program;
      bpm = this.bpm;
    }
    this.stopVoices(ctx.currentTime);
    this.program = program;
    this.bpm = bpm;
    this.epoch++;
    const loop = this.loopTicks();
    const resumeFrom = this.resumeTick ?? this.pausedTick;
    this.resumeTick = null;
    const paused = resumeFrom === null ? null : resumeFrom - this.offset();
    // From the paused place if it's inside what plays (a loop range included), else from its start.
    let from = paused !== null && paused >= 0 && paused < loop ? paused : 0;
    let time = ctx.currentTime + START_DELAY_S;
    if (at) {
      // Heard at at.perf means scheduled one output latency earlier.
      const wanted = ctx.currentTime + (at.perf - performance.now()) / 1000 - outputLatency(ctx);
      from = loopPosition(at.tick - this.offset() + Math.max(0, time - wanted) * ticksPerSecond(bpm), loop);
      time = Math.max(time, wanted);
    }
    this.pausedTick = null;
    this.anchor = { tick: from, time, bpm };
    this.scheduledUntil = from;
    this.startClock();
    this.schedule();
    this.emit();
  }

  /**
   * Where playback resumes after a pause: the position sound had been sent to the speakers up to.
   * The playhead shows the heard position, which is one output latency earlier; resuming from that
   * repeated the last hits on Bluetooth (finding 16).
   */
  private resumeTick: number | null = null;

  /**
   * Re-times playback so that `at.tick` (pattern or song ticks) is heard at `at.perf`, without
   * stopping anything that is sounding: a play-together cue for what is already playing, or the
   * regular correction while linked (finding 30: every cue restarted the engine, cutting pad
   * tails, and nothing corrected slow drift). Within `tolerance` seconds it changes nothing.
   * Anything else (stopped, another program) starts playback as `play` does.
   */
  async retime(program: Program, bpm: number, at: { tick: number; perf: number }, tolerance = 0.005) {
    const ctx = this.ctx;
    if (!ctx || !this.anchor || !this.program || this.program.id !== program.id || this.program.start !== program.start)
      return this.play(program, bpm, at);
    if (bpm !== this.bpm) this.update(program, bpm);
    const anchor = this.anchor;
    if (!anchor) return;
    const tps = ticksPerSecond(bpm);
    const loop = this.loopTicks();
    const now = ctx.currentTime + MARGIN_S;
    // Where it should be at `now`, and where it is.
    const wantedAt = ctx.currentTime + (at.perf - performance.now()) / 1000 - outputLatency(ctx);
    const target = at.tick - this.offset() + (now - wantedAt) * tps;
    const current = tickAt(anchor, now);
    let diff = loopPosition(target, loop) - loopPosition(current, loop);
    if (diff > loop / 2) diff -= loop;
    if (diff < -loop / 2) diff += loop;
    if (Math.abs(diff) / tps < tolerance) return;
    this.anchor = { tick: current + diff, time: now, bpm };
    this.rescan(ctx.currentTime);
    this.emit();
  }

  /** Stops sound but keeps the position, so the playhead stays where you paused. */
  pause() {
    if (!this.anchor) return;
    this.pausedTick = this.positionTick() ?? 0;
    if (this.ctx && this.program) this.resumeTick = this.offset() + loopPosition(tickAt(this.anchor, Math.max(this.anchor.time, this.ctx.currentTime)), this.loopTicks());
    this.halt();
    this.emit();
  }

  /**
   * Moves the playhead to `tick`. While playing, playback carries on from there straight away;
   * otherwise the playhead waits there and Play starts from it.
   */
  seek(tick: number) {
    if (!this.program) return;
    this.resumeTick = null;
    // Inside a loop range a seek lands inside it.
    const t = Math.min(this.loopTicks() - 1, Math.max(0, Math.round(tick) - this.offset()));
    if (this.ctx && this.anchor) {
      const now = this.ctx.currentTime;
      this.stopVoices(now);
      this.epoch++;
      this.anchor = { tick: t, time: now + MARGIN_S, bpm: this.bpm };
      this.scheduledUntil = t;
      this.schedule();
    } else {
      // Stopped or paused: keep the exact place, even outside a loop range (a click outside the
      // loop clears it right after). Play starts there if it's inside what plays, else at its start.
      this.pausedTick = Math.max(0, Math.round(tick));
    }
    // A new object even if the state is unchanged, so a paused playhead redraws where it moved to.
    this.snapshot = { ...this.snapshot };
    this.emit();
  }

  /** Stops and returns to the beginning. */
  stop() {
    this.pausedTick = null;
    this.resumeTick = null;
    this.halt();
    this.emit();
  }

  private halt() {
    this.playRequest++;
    this.restoreAutomated();
    this.stopClock();
    if (this.ctx) this.stopVoices(this.ctx.currentTime);
    this.anchor = null;
  }

  /**
   * Called whenever the project or the play mode changes. Handles edits to what's playing, a
   * different pattern being selected, switching between Pattern and Song mode, length and tempo
   * changes, and the pattern disappearing (undefined).
   */
  update(program: Program | undefined, bpm: number) {
    const previous = this.program;
    if (!this.ctx || !this.anchor) {
      this.program = program ?? null;
      this.bpm = bpm;
      if (this.pausedTick !== null) {
        // Paused on something that's gone, or something else selected: keep a valid position.
        const start = program?.start ?? 0;
        if (!program) this.pausedTick = null;
        else if (this.pausedTick < start || this.pausedTick >= start + this.loopTicks()) this.pausedTick = start;
        if (previous?.id !== program?.id || this.pausedTick === null) this.emit();
      }
      return;
    }
    if (!program) {
      this.stop();
      return;
    }
    if (program === previous && bpm === this.bpm) return;
    const tempoChanged = bpm !== this.bpm;
    const now = this.ctx.currentTime;
    const at = now + MARGIN_S;
    const oldLoop = this.loopTicks();
    const oldOffset = this.offset();
    const switched =
      !previous || previous.id !== program.id || previous.loopTicks !== program.loopTicks || (previous.start ?? 0) !== (program.start ?? 0);
    this.program = program;
    if (switched) {
      // Continue at the same place; outside a new loop range or past a shorter loop, from its start.
      const position = oldOffset + loopPosition(tickAt(this.anchor, at), oldLoop) - this.offset();
      const loop = this.loopTicks();
      this.anchor = { tick: position >= 0 && position < loop ? position : 0, time: at, bpm };
      this.epoch++;
    } else if (tempoChanged) {
      this.anchor = reanchor(this.anchor, at, bpm);
    }
    this.bpm = bpm;
    if (!program.automation.length) this.restoreAutomated();
    this.fadeStale(now, tempoChanged);
    this.rescan(now);
    this.emit();
  }

  /** Cancels voices that haven't started and books the window again from now. */
  private rescan(now: number) {
    if (!this.anchor) return;
    this.cancelPending(now);
    const at = now + MARGIN_S;
    // Book again from one swing-width earlier: a swung note sounds after its grid tick, so one whose
    // grid tick has passed may not have sounded yet (it was just cancelled). Notes still booked are
    // skipped by key, and notes already in the past are never played late.
    this.scheduledUntil = this.anchor.tick + Math.max(0, (at - this.anchor.time) * ticksPerSecond(this.anchor.bpm) - SWING_MAX_TICKS);
    this.schedule();
  }

  /**
   * The shared channel settings (or a local preview while a knob is dragged). Volume and pan
   * glide; a tuning change re-books notes that haven't started.
   */
  setChannels(channels: readonly ChannelInfo[]) {
    const old = this.channels;
    this.channels = new Map(channels.map((c) => [c.ch, c]));
    if (!this.ctx || !this.mixer) return;
    const now = this.ctx.currentTime;
    for (const c of channels) this.mixer.updateChannel(c, now);
    // Tuning, instrument, or a channel deleted or restored: re-book what hasn't started yet.
    const changed = channels.some((c) => {
      const o = old.get(c.ch);
      return !o || c.root !== o.root || c.fine !== o.fine || c.instrument !== o.instrument || c.deleted !== o.deleted;
    });
    if (changed && this.anchor) this.rescan(now);
  }

  private mixerTracks: readonly MixerTrack[] = [];
  private mutedTracks: ReadonlySet<number> = new Set();
  private soloTrack: number | null = null;

  /** The shared mixer settings (faders, effects, sends), or a local preview while a fader moves. */
  setMixer(tracks: readonly MixerTrack[], bpm: number) {
    this.mixerTracks = tracks;
    if (this.ctx && this.mixer) this.mixer.applyMixer(tracks, bpm, this.ctx.currentTime);
  }

  /** Mixer track mute and solo (local to this screen, like channels'). */
  setTrackMix(muted: ReadonlySet<number>, solo: number | null) {
    this.mutedTracks = new Set(muted);
    this.soloTrack = solo;
    if (this.ctx && this.mixer) this.mixer.setTrackMutes(this.mutedTracks, solo, this.ctx.currentTime);
  }

  /** Each mixer track's peak level now (0 when nothing has played yet), for the meters. */
  /** What the effect in a mixer slot is doing right now (the compressor), or null. */
  effectMeter(n: number, slot: number) {
    return this.mixer?.effectMeter(n, slot) ?? null;
  }

  /** The master's loudness (LUFS) and peak, while live; null before the first report. */
  loudness() {
    return this.mixer?.loudnessNow ?? null;
  }

  resetLoudness() {
    this.mixer?.resetLoudness();
  }

  /** An effect's output spectrum while something plays (the EQ's picture), else null. */
  effectSpectrum(n: number, slot: number) {
    return this.anchor ? (this.mixer?.effectSpectrum(n, slot) ?? null) : null;
  }

  /** Each mixer track's [left, right] peak level. */
  levels(): Level[] {
    return this.mixer?.levels() ?? [];
  }

  setMix(muted: ReadonlySet<number>, solo: number | null) {
    this.muted = new Set(muted);
    this.solo = solo;
    if (!this.ctx || !this.mixer) return;
    this.mixer.setMutes((ch) => this.muteGain(ch), this.ctx.currentTime);
  }

  private muteGain(ch: ChannelIndex): number {
    return this.muted.has(ch) || (this.solo !== null && this.solo !== ch) ? 0 : 1;
  }

  /** The channel a note plays on, if it can play: known and not deleted. */
  private playable = (ch: ChannelIndex): ChannelInfo | null => {
    const c = this.channels.get(ch);
    return c && c.deleted === null ? c : null;
  };

  /** Decoded samples, from the sample store (src/samples). */
  private sampleOf = (id: string): AudioBuffer | null => (samples.get(id) as AudioBuffer | undefined) ?? null;

  /** Live booking: Cut itself looks at every booked voice on the channel. */
  private booking(mixer: Mixer): BookingContext {
    return {
      mixer,
      channel: this.playable,
      muteGain: (ch) => this.muteGain(ch),
      sample: this.sampleOf,
      sounding: (ch) => [...this.booked.values()].filter((b) => b.note?.ch === ch).map((b) => b.voice),
    };
  }

  private previewing: AudioBufferSourceNode | null = null;

  /**
   * Plays a sound from the sound browser once, straight to the master (only you hear it; nothing
   * is written to the project). A new preview stops the last one. Returns a stop function.
   */
  async preview(audio: AudioBuffer, onEnd?: () => void, volume = 0.7): Promise<() => void> {
    const ctx = await this.context();
    this.stopPreview();
    const src = ctx.createBufferSource();
    src.buffer = audio;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(this.mixer!.master);
    src.onended = () => {
      gain.disconnect();
      if (this.previewing === src) this.previewing = null;
      onEnd?.();
    };
    src.start();
    this.previewing = src;
    return () => {
      if (this.previewing === src) this.stopPreview();
    };
  }

  stopPreview() {
    try {
      this.previewing?.stop();
    } catch {
      /* already stopped */
    }
    this.previewing = null;
  }

  /** Plays one note now, bypassing mute (not volume, pan or tuning), for piano keys and placing notes. */
  async audition(ch: ChannelIndex, pitch: number, vel = 100) {
    const ctx = await this.context();
    const note: Note = { ch, tick: 0, len: STEP_TICKS, pitch, vel };
    // Straight past mute and solo: you hear the key you pressed.
    bookNote({ ...this.booking(this.mixer!), muteGain: () => 1, sounding: () => [] }, note, ctx.currentTime + MARGIN_S, 0.3);
  }

  /** Notes that came due while the page was stalled and were skipped (never played late). */
  droppedNotes = 0;
  private droppedReported = 0;

  private schedule = () => {
    const ctx = this.ctx;
    const mixer = this.mixer;
    const anchor = this.anchor;
    const program = this.program;
    if (!ctx || !mixer || !anchor || !program) return;
    const now = ctx.currentTime;
    const nowTick = tickAt(anchor, Math.max(now, anchor.time));
    // After a stall (background tab), skip missed notes instead of playing a burst. Counted, so a
    // stall that drops notes shows up (cross-check finding 11).
    if (this.scheduledUntil < nowTick - STEP_TICKS) {
      this.droppedNotes += occurrencesIn(program.notes, this.loopTicks(), this.scheduledUntil, nowTick, program.swing, program.start ?? 0).length;
      this.scheduledUntil = nowTick;
    }
    const horizon = tickAt(anchor, now + LOOKAHEAD_S);
    if (horizon <= this.scheduledUntil) return;
    const tps = ticksPerSecond(anchor.bpm);
    const booking = this.booking(mixer);
    for (const occ of occurrencesIn(program.notes, this.loopTicks(), this.scheduledUntil, horizon, program.swing, program.start ?? 0)) {
      const key = `${this.epoch}:${occ.key}`;
      if (this.booked.has(key)) continue;
      const when = timeAt(anchor, occ.absTick);
      if (when < now) {
        this.droppedNotes++; // never play late
        continue;
      }
      const voice = bookNote(booking, occ.note, when, occ.lenTicks / tps);
      if (!voice) continue; // a deleted or unknown channel stays silent
      this.booked.set(key, { voice, noteId: occ.noteId, note: occ.note });
      if (import.meta.env.DEV) {
        this.scheduledEvents.push({ key, ch: occ.note.ch, pitch: occ.note.pitch, when });
        if (this.scheduledEvents.length > 2000) this.scheduledEvents.splice(0, 1000);
      }
    }
    this.bookAudioClips(booking, anchor, program, now);
    if (this.droppedNotes !== this.droppedReported) {
      console.warn(`DAWble: ${this.droppedNotes - this.droppedReported} note(s) skipped: the page was too busy to schedule them in time`);
      this.droppedReported = this.droppedNotes;
    }
    this.steerAutomation(mixer, program, horizon, now);
    this.scheduledUntil = horizon;
    // Forget voices that have finished.
    for (const [key, b] of this.booked) if (b.voice.end < now) this.booked.delete(key);
  };

  /**
   * Audio clips that start in the window, or are already under the playhead when playback
   * starts or jumps (they join mid-way, as in FL). One voice per clip per pass.
   */
  private bookAudioClips(booking: BookingContext, anchor: Anchor, program: Program, now: number) {
    if (!program.audio.length) return;
    const loop = this.loopTicks();
    const from = this.scheduledUntil;
    const horizon = tickAt(anchor, now + LOOKAHEAD_S);
    const tps = ticksPerSecond(anchor.bpm);
    for (let k = Math.floor(from / loop); k * loop < horizon; k++) {
      for (const ev of program.audio) {
        const start = k * loop + ev.tick;
        const end = k * loop + Math.min(ev.tick + ev.len, loop);
        if (end <= from) continue;
        if (start >= horizon) {
          if (start < horizon + tps) void prepareAudioClip(booking, ev, anchor.bpm);
          continue;
        }
        const key = `${this.epoch}:a:${ev.id}@${k}`;
        if (this.booked.has(key)) continue;
        let joinAt = Math.max(start, from);
        let when = timeAt(anchor, joinAt);
        if (when < now + MARGIN_S) {
          when = now + MARGIN_S;
          joinAt = tickAt(anchor, when);
        }
        if (joinAt >= end) continue;
        const voice = bookAudio(booking, ev, when, (joinAt - start + (ev.skip ?? 0)) / tps, (end - joinAt) / tps, anchor.bpm);
        if (!voice) continue;
        this.booked.set(key, { voice, noteId: ev.id, note: null, audio: ev });
        if (import.meta.env.DEV) this.scheduledEvents.push({ key, ch: ev.channel ?? -1, pitch: 0, when });
      }
    }
  }

  /** Targets automation has moved: put back to their stored settings when playback stops. */
  private automated = false;

  /**
   * Live automation (FL's automation clips): every scheduler tick, each target ramps to its curve's
   * value a little ahead, arriving exactly at that moment, so the sound follows the curve on time.
   * (It used to start gliding at once toward the value 120 ms ahead, which sounded early and
   * smeared next to the export: cross-check finding 18.) The first value of a run is a jump.
   */
  private steerAutomation(mixer: Mixer, program: Program, _horizon: number, now: number) {
    if (!program.automation.length || !this.anchor) return;
    const at = now + AUTOMATION_AHEAD_S;
    const pos = loopPosition(tickAt(this.anchor, at), this.loopTicks());
    for (const { t, value } of automationAt(program.automation, pos, mixer).values()) {
      mixer.automate(t, value, at, this.automated ? "ramp" : "jump", t.kind === "channel" ? this.playable(t.ch) : null);
    }
    this.automated = true;
  }

  /** After automation: every setting back to what is stored (and shown). */
  private restoreAutomated() {
    if (!this.automated || !this.ctx || !this.mixer) return;
    this.automated = false;
    const now = this.ctx.currentTime;
    this.mixer.applyMixer(this.mixerTracks, this.bpm, now);
    for (const c of this.channels.values()) this.mixer.updateChannel(c, now);
  }

  /**
   * Cancels voices that haven't started yet; the rescan re-books the ones still valid. It cancels
   * from exactly where the rescan books again (now + MARGIN_S): a voice before that stays booked
   * (booking skips keys already booked), so no note falls between the two. They used to differ
   * (2.5 ms against 5 ms), and notes in between were dropped: about 15 % while turning Swing.
   */
  private cancelPending(now: number) {
    const cancelled = new Set<string>();
    for (const [key, b] of this.booked) {
      if (b.voice.start > now + MARGIN_S) {
        b.voice.cancel();
        this.booked.delete(key);
        cancelled.add(key);
      }
    }
    // Keep the test log to voices that will actually sound.
    if (import.meta.env.DEV && cancelled.size) {
      const kept = this.scheduledEvents.filter((e) => !(cancelled.has(e.key) && e.when > now));
      this.scheduledEvents.splice(0, this.scheduledEvents.length, ...kept);
    }
  }

  /** Fades sounding voices whose note was deleted or changed. */
  private fadeStale(now: number, tempoChanged: boolean) {
    const current = new Map(this.program?.notes.map((n) => [n.id, n.note]) ?? []);
    const audio = new Map(this.program?.audio.map((a) => [a.id, a]) ?? []);
    for (const [key, b] of this.booked) {
      const note = b.note && current.get(b.noteId);
      const ev = b.audio && audio.get(b.noteId);
      // Compare by value: the store rebuilds every note object in a pattern after any edit there.
      const same = b.note ? !!note && sameNote(note, b.note) : !!ev && sameAudioEvent(ev, b.audio!) && !(tempoChanged && ev.fitTempo !== undefined);
      if (!same) {
        if (b.voice.start > now) b.voice.cancel();
        else b.voice.fade(now);
        this.booked.delete(key);
      }
    }
  }

  private stopVoices(now: number) {
    for (const b of this.booked.values()) {
      if (b.voice.start > now) b.voice.cancel();
      else b.voice.fade(now);
    }
    this.booked.clear();
  }

  private startClock() {
    this.stopClock();
    try {
      this.clock ??= new Worker(new URL("./clock.worker.ts", import.meta.url), { type: "module" });
      this.clock.onmessage = this.schedule;
      // A worker that fails to load reports it later, not as a throw: fall back to a timer then.
      this.clock.onerror = () => {
        this.clock = null;
        if (this.anchor && !this.fallbackTimer) this.fallbackTimer = setInterval(this.schedule, 25);
      };
      this.clock.postMessage({ run: true, ms: 25 });
    } catch {
      this.fallbackTimer = setInterval(this.schedule, 25);
    }
  }

  /** The audio device's sample rate (0 before the sound starts). */
  get sampleRate() {
    return this.ctx?.sampleRate ?? 0;
  }

  /** An audio device problem the studio should show: null when there is none. */
  audioProblem: "interrupted" | "unavailable" | "lowRate" | null = null;

  private reportAudio(problem: "interrupted" | "unavailable" | "lowRate") {
    if (this.audioProblem === problem) return;
    this.audioProblem = problem;
    this.emit();
  }

  private stopClock() {
    this.clock?.postMessage({ run: false });
    if (this.fallbackTimer) clearInterval(this.fallbackTimer);
    this.fallbackTimer = null;
  }

  /** Silences and releases everything: the audio device, the clock worker and listeners. */
  dispose() {
    this.stop();
    this.clock?.terminate();
    this.clock = null;
    void this.ctx?.close();
    this.ctx = null;
    this.starting = null;
    this.listeners.clear();
  }

  /**
   * Renders one loop of a pattern, or the whole song, plus a 1 s tail, to a 16-bit stereo WAV,
   * faster than real time. Uses the current mute/solo and channel settings.
   */
  async renderWav(program: Program, bpm: number, format: WavFormat = "16", rate = RENDER_RATE): Promise<Blob> {
    return encodeWav(await this.render(program, bpm, rate), format);
  }

  /**
   * Stems: one render per channel that plays (through its mixer track and master), plus one for
   * unlinked audio clips, handed over one at a time so each can be encoded and let go before the
   * next is made (cross-check finding 21). Each render books only its own channel's notes. Every
   * channel is heard in its stem whatever this screen's mute and solo, so the stems add up to the
   * whole mix.
   */
  async *stems(program: Program, bpm: number, rate = RENDER_RATE): AsyncGenerator<{ name: string; audio: AudioBuffer; index: number; total: number }> {
    // One snapshot of the channels and mixer for every stem: a partner's change mid-export must not
    // reach only the later stems. The master's own effects are left out, and the stems skip the
    // master limiter, so they add up to the mix before the master (cross-check finding 19).
    const channels = new Map(this.channels);
    const playable = (ch: ChannelIndex): ChannelInfo | null => {
      const c = channels.get(ch);
      return c && c.deleted === null ? c : null;
    };
    const tracks = this.mixerTracks.map((t) => (t.n === 0 ? { ...t, effects: t.effects.map(() => null) } : t));
    const used = new Set(program.notes.filter((n) => !n.note.mute).map((n) => n.note.ch));
    for (const ev of program.audio) if (ev.channel !== undefined) used.add(ev.channel);
    const mix = { tracks, muted: new Set<number>(), solo: null };
    const list = [...used].filter((ch) => playable(ch));
    const unlinked = program.audio.filter((ev) => ev.channel === undefined);
    const total = list.length + (unlinked.length ? 1 : 0);
    let index = 0;
    for (const ch of list) {
      const selected = { ...program, notes: program.notes.filter((n) => n.note.ch === ch), audio: program.audio.filter((ev) => ev.channel === ch) };
      const audio = await renderProgram(selected, bpm, playable, (c) => (c === ch ? 1 : 0), this.sampleOf, mix, true, true, rate);
      yield { name: playable(ch)!.name, audio, index: index++, total };
    }
    if (unlinked.length)
      yield { name: "Audio clips", audio: await renderProgram({ ...program, notes: [], audio: unlinked }, bpm, playable, () => 0, this.sampleOf, mix, true, true, rate), index, total };
  }

  /** Every stem at once (tests and small exports; the studio uses `stems` to stream them). */
  async renderStems(program: Program, bpm: number): Promise<{ name: string; audio: AudioBuffer }[]> {
    const out: { name: string; audio: AudioBuffer }[] = [];
    for await (const s of this.stems(program, bpm)) out.push({ name: s.name, audio: s.audio });
    return out;
  }

  /** All channels at once rendered the way stems are (no master effects or limiter): their sum's reference. */
  renderStemsMix(program: Program, bpm: number): Promise<AudioBuffer> {
    const tracks = this.mixerTracks.map((t) => (t.n === 0 ? { ...t, effects: t.effects.map(() => null) } : t));
    return renderProgram(program, bpm, this.playable, () => 1, this.sampleOf, { tracks, muted: new Set(), solo: null }, true, true);
  }

  /** The rendered audio itself (export, and tests that check what is heard). */
  render(program: Program, bpm: number, rate = RENDER_RATE): Promise<AudioBuffer> {
    return renderProgram(
      program,
      bpm,
      this.playable,
      (ch) => this.muteGain(ch),
      this.sampleOf,
      { tracks: this.mixerTracks, muted: this.mutedTracks, solo: this.soloTrack },
      true,
      false,
      rate,
    );
  }
}

export const engine = new AudioEngine();

// Development only: when this file is hot-swapped, the old engine would keep playing with no
// buttons connected to it (heard as a second, layered copy). Shut it down instead.
if (import.meta.hot) import.meta.hot.dispose(() => engine.dispose());
