/**
 * The start page's Sequencer: the studio's own panel parts (StepRow, MuteLight, Knob) with a
 * the drums of the demo project (its patterns and one-shots), played through the studio's Sampler
 * (`playNote`) on a small audio graph of its own. It edits nothing saved; its audio context starts on the first click, as browsers
 * require.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { CHANNEL_LIMITS, DEFAULT_CHANNEL, STEP_TICKS, type ChannelInfo } from "../../shared/schema";
import { instrumentLevel, makeNoise, playNote } from "../audio/devices";
import { StepRow, type StepChange } from "../ui/StepRow";
import { MuteLight } from "../ui/MuteLight";
import { Knob } from "../ui/Knob";
import { TransportButton } from "../ui/ToolButton";
import { PlayGlyph } from "../ui/icons";
import { formatPan, formatVol } from "./ChannelSettingsPopup";

const STEPS = 64;
const BPM = 170;
const STEP_S = 60 / BPM / 4;
/** Notes are booked this far ahead, every 25 ms (the studio's look-ahead scheduling). */
const AHEAD_S = 0.12;
const TICK_MS = 25;

/** A note: start in ticks (240 a step), key (C5 = 60), velocity. */
type Hit = readonly [tick: number, pitch: number, vel: number];

interface Row {
  readonly name: string;
  /** Its one-shot, public/home/drums/<file>.wav (the drums of the demo project). */
  readonly file: string;
  readonly color: number;
  readonly out: number;
  readonly notes: readonly Hit[];
  /** Starting volume knob, 0-125 (100 if absent). */
  readonly vol?: number;
}

const at = (...ticks: number[]): Hit[] => ticks.map((t) => [t, 60, 100]);

/** The drum patterns of the owner's beat "Tasty" (170 BPM, four bars), without its 808s. Hat 2 sits lower in the mix. */
const ROWS: readonly Row[] = [
  {
    name: "Kick",
    vol: 111,
    file: "kick",
    color: 0,
    out: 1,
    notes: [[0, 60, 127], [960, 60, 100], [2880, 60, 100], [6240, 60, 100], [8640, 60, 127], [11040, 60, 127], [12480, 60, 127], [13440, 60, 127]],
  },
  { name: "Clap", file: "clap", color: 1, out: 2, notes: at(1920, 5760, 9600, 13440) },
  {
    name: "Hat",
    file: "hat",
    color: 2,
    out: 3,
    notes: [
      ...at(0, 480, 960, 1920, 2880, 3360, 3840, 4800, 5280, 5760, 6240, 6720, 7200, 7680, 8160, 8640, 9600, 10560, 11040, 11520, 12000, 12480, 12960, 13440, 13920, 14400, 14880),
      // The rolls, pitched as in the beat.
      [3360, 52, 100], [3440, 52, 100], [3520, 52, 100], [4800, 52, 100],
      [6240, 57, 100], [6400, 57, 100], [6560, 57, 100], [6720, 57, 100],
      [10560, 49, 100], [10640, 49, 100], [10720, 49, 100],
      [12960, 54, 100], [13120, 54, 100], [13280, 54, 100], [13440, 54, 100],
      [14400, 49, 100], [14880, 49, 100],
    ],
  },
  {
    name: "Hat 2",
    file: "hat-2",
    color: 11,
    out: 3,
    vol: 108,
    notes: at(0, 960, 1920, 2880, 3840, 4800, 5760, 6000, 6720, 7680, 8640, 9600, 10560, 11520, 12480, 13440, 13680, 14400),
  },
  { name: "Open hat", file: "open-hat", color: 6, out: 3, vol: 109, notes: at(960, 2880, 8640, 10560) },
  { name: "Open hat 2", file: "open-hat-2", color: 9, out: 3, notes: at(5760) },
  { name: "Snare", file: "snare", color: 5, out: 2, notes: at(4320, 11040, 12000) },
];

const CHANNELS: readonly ChannelInfo[] = ROWS.map((r, i) => ({
  ...DEFAULT_CHANNEL,
  ch: i,
  name: r.name,
  instrument: "sampler",
  color: r.color,
  order: i,
  deleted: null,
  params: {},
  sample: null,
  out: r.out,
}));

const startNotes = () => ROWS.map((r) => [...r.notes]);
const stepOf = (tick: number) => Math.floor(tick / STEP_TICKS);

interface Audio {
  readonly ctx: AudioContext;
  readonly noise: AudioBuffer;
  /** Each row's one-shot, once downloaded and decoded. */
  readonly buffers: (AudioBuffer | null)[];
  readonly vol: readonly GainNode[];
  readonly pan: readonly StereoPannerNode[];
}

/** The one-shots' files, fetched once when the page shows the Sequencer. */
let files: Promise<ArrayBuffer>[] | null = null;
const downloads = () => (files ??= ROWS.map((r) => fetch(`/home/drums/${r.file}.wav`).then((res) => res.arrayBuffer())));

function makeAudio(): Audio {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -3;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(limiter).connect(ctx.destination);
  const pan = ROWS.map(() => {
    const p = ctx.createStereoPanner();
    p.connect(master);
    return p;
  });
  const buffers: (AudioBuffer | null)[] = ROWS.map(() => null);
  downloads().forEach((file, i) => {
    void file
      .then((data) => ctx.decodeAudioData(data.slice(0)))
      .then((b) => (buffers[i] = b))
      .catch(() => undefined);
  });
  const vol = CHANNELS.map((c, i) => {
    const g = ctx.createGain();
    g.gain.value = 10 ** (instrumentLevel(c) / 20);
    g.connect(pan[i]!);
    return g;
  });
  return { ctx, noise: makeNoise(ctx), buffers, vol, pan };
}

interface Mix {
  readonly vol: number;
  readonly pan: number;
  readonly muted: boolean;
}

/** Each row's volume knob (as the studio's: squared, on top of the instrument's level) and pan. */
function applyMix(a: Audio, mix: readonly Mix[]) {
  mix.forEach((m, i) => {
    a.vol[i]!.gain.setTargetAtTime(10 ** (instrumentLevel(CHANNELS[i]!) / 20) * (m.vol / 100) ** 2, a.ctx.currentTime, 0.01);
    a.pan[i]!.pan.setTargetAtTime(m.pan / 100, a.ctx.currentTime, 0.01);
  });
}

export function HomeSequencer() {
  const [notes, setNotes] = useState<Hit[][]>(startNotes);
  const [mix, setMix] = useState<Mix[]>(() => ROWS.map((r) => ({ vol: r.vol ?? CHANNEL_LIMITS.vol.def, pan: 0, muted: false })));
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const live = useRef({ notes, mix });
  live.current = { notes, mix };
  const audio = useRef<Audio | null>(null);

  const ensureAudio = () => {
    if (!audio.current) {
      audio.current = makeAudio();
      applyMix(audio.current, live.current.mix);
    }
    void audio.current.ctx.resume();
    return audio.current;
  };

  const play = (a: Audio, row: number, [, pitch, vel]: Hit, when: number) => {
    const buffer = a.buffers[row];
    if (!buffer) return;
    playNote(a.ctx, a.vol[row]!, CHANNELS[row]!, { ch: row, tick: 0, len: STEP_TICKS, pitch, vel }, when, buffer.duration, a.noise, undefined, buffer);
  };

  useEffect(() => {
    if (!playing) return;
    const a = ensureAudio();
    const start = a.ctx.currentTime + 0.05;
    let next = 0;
    const book = () => {
      while (start + next * STEP_S < a.ctx.currentTime + AHEAD_S) {
        const step = next % STEPS;
        const when = start + next * STEP_S;
        // Each note at its own tick inside the step (the rolls are shorter than a step).
        live.current.notes.forEach((row, r) => {
          if (live.current.mix[r]!.muted) return;
          for (const hit of row) if (stepOf(hit[0]) === step) play(a, r, hit, when + ((hit[0] - step * STEP_TICKS) / STEP_TICKS) * STEP_S);
        });
        next++;
      }
    };
    book();
    const timer = window.setInterval(book, TICK_MS);
    let frame = 0;
    const draw = () => {
      const t = a.ctx.currentTime - start;
      setNow(t < 0 ? null : Math.floor(t / STEP_S) % STEPS);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      window.clearInterval(timer);
      cancelAnimationFrame(frame);
      setNow(null);
    };
  }, [playing]);

  useEffect(() => {
    downloads();
    return () => void audio.current?.ctx.close();
  }, []);

  // Volume and pan act on the running graph at once.
  useEffect(() => {
    if (audio.current) applyMix(audio.current, mix);
  }, [mix]);

  const commit = (row: number, changes: StepChange[]) => {
    // Turning a step on adds a note at its start; turning it off removes every note in it.
    setNotes((all) =>
      all.map((hits, i) => {
        if (i !== row) return hits;
        const off = new Set(changes.filter((c) => !c.on).map((c) => c.step));
        const kept = hits.filter((h) => !off.has(stepOf(h[0])));
        const added = changes.filter((c) => c.on && !kept.some((h) => stepOf(h[0]) === c.step)).map((c): Hit => [c.step * STEP_TICKS, 60, 100]);
        return [...kept, ...added];
      }),
    );
    // A step turned on while stopped plays once, so its sound is heard.
    const on = changes.find((c) => c.on);
    if (on && !playing) {
      const a = ensureAudio();
      play(a, row, [on.step * STEP_TICKS, 60, 100], a.ctx.currentTime + 0.01);
    }
  };
  const setRow = (row: number, patch: Partial<Mix>) => setMix((m) => m.map((x, i) => (i === row ? { ...x, ...patch } : x)));

  return (
    <section className="panel sequencer home-sequencer" aria-label="Sequencer">
      <div className="panel-head">
        <h2>Sequencer</h2>
        <TransportButton label={playing ? "Stop pattern" : "Play pattern"} glyph={<PlayGlyph />} active={playing} onClick={() => setPlaying((p) => !p)} />
        <span className="panel-sub">{BPM} BPM</span>
        <span className="panel-spacer" />
        <button className="toolbtn" onClick={() => setNotes(startNotes())}>
          Reset
        </button>
      </div>
      <div className="sequencer-rows">
        {ROWS.map((r, row) => {
          const color = `var(--ch-${r.color})`;
          const m = mix[row]!;
          return (
            <div className="seqrow" key={r.name} data-steps={STEPS} style={{ "--ch": color } as CSSProperties}>
              <MuteLight
                name={r.name}
                color={color}
                muted={m.muted}
                soloed={false}
                silencedBySolo={false}
                onToggleMute={() => setRow(row, { muted: !m.muted })}
                onToggleSolo={() => setRow(row, { muted: false })}
              />
              <Knob
                label={`${r.name} pan`}
                value={m.pan}
                min={CHANNEL_LIMITS.pan.min}
                max={CHANNEL_LIMITS.pan.max}
                defaultValue={CHANNEL_LIMITS.pan.def}
                format={formatPan}
                bipolar
                onCommit={(v) => setRow(row, { pan: v })}
              />
              <Knob
                label={`${r.name} volume`}
                value={m.vol}
                min={CHANNEL_LIMITS.vol.min}
                max={CHANNEL_LIMITS.vol.max}
                defaultValue={CHANNEL_LIMITS.vol.def}
                format={formatVol}
                onCommit={(v) => setRow(row, { vol: v })}
              />
              <span className="seqrow-out num" aria-label={`${r.name} mixer track ${r.out}`}>
                {r.out}
              </span>
              <div className="seqrow-name-slot">
                <span className="seqrow-name">{r.name}</span>
              </div>
              <StepRow
                name={r.name}
                color={color}
                steps={Array.from({ length: STEPS }, (_, step) => notes[row]!.some((h) => stepOf(h[0]) === step))}
                current={now}
                onCommit={(c) => commit(row, c)}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}
