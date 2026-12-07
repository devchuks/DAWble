/**
 * More drums (30 Nov 2026, the owner: "we need more instruments"): snare, open hat, tom, rim,
 * shaker and crash, each a small synthesised voice like the Kick, Clap and Hat. Every one follows
 * the key it's played on (a higher key is higher and shorter), so toms can be tuned across keys.
 */
import {
  clampHz,
  handle,
  makeAmp,
  noiseOffsetOf,
  noiseSource,
  timeScaleOf,
  transpose,
  velocityGain,
  type InstrumentDevice,
} from "./voice";
import { hat } from "./hat";

/** Snare: a short pitched body and a burst of filtered noise (the snares). */
export const snare: InstrumentDevice = {
  id: "snare",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const snappy = param("snappy") / 100;
    amp.gain.linearRampToValueAtTime(level, when + 0.001);
    const end = when + decay + 0.03;
    // Body: a triangle that drops a little in pitch.
    const body = ctx.createOscillator();
    body.type = "triangle";
    body.frequency.setValueAtTime(clampHz(ctx, 240 * t), when);
    body.frequency.exponentialRampToValueAtTime(clampHz(ctx, 180 * t), when + 0.04);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.9 * (1 - snappy * 0.5), when);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, when + Math.min(decay, 0.18 * scale));
    body.connect(bodyGain).connect(amp);
    body.start(when);
    body.stop(end);
    // Snares: high-passed noise, peaked around the tone.
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = clampHz(ctx, 900 * t);
    const peak = ctx.createBiquadFilter();
    peak.type = "peaking";
    peak.frequency.value = clampHz(ctx, param("tone") * t);
    peak.gain.value = 8;
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.25 + snappy * 0.6, when);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, when + decay);
    const src = noiseSource(ctx, noise, when, end - when, noiseOffsetOf(note), 1);
    src.connect(high).connect(peak).connect(noiseGain).connect(amp);
    return handle(when, { sources: [body, src], nodes: [bodyGain, high, peak, noiseGain], amp, end });
  },
};

/** Open hat: the Hat with a long decay by default (its own channel, so a closed hat can cut it). */
export const openHat: InstrumentDevice = { id: "ohat", play: hat.play };

/** Tom: a sine that drops in pitch, tuned to the key (play toms across keys). */
export const tom: InstrumentDevice = {
  id: "tom",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const f = param("pitch") * t;
    const drop = 1 + param("drop") / 100;
    const body = ctx.createOscillator();
    body.frequency.setValueAtTime(clampHz(ctx, f * drop), when);
    body.frequency.exponentialRampToValueAtTime(clampHz(ctx, f), when + Math.min(decay, 0.12 * scale));
    amp.gain.linearRampToValueAtTime(level, when + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    const end = when + decay + 0.02;
    body.connect(amp);
    body.start(when);
    body.stop(end);
    // A little stick noise on the attack.
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = clampHz(ctx, f * 8);
    const click = ctx.createGain();
    click.gain.setValueAtTime(0.25, when);
    click.gain.exponentialRampToValueAtTime(0.001, when + 0.02);
    const src = noiseSource(ctx, noise, when, 0.03, noiseOffsetOf(note), 1);
    src.connect(band).connect(click).connect(amp);
    return handle(when, { sources: [src, body], nodes: [band, click], amp, end });
  },
};

/** Rim: a short, hollow knock (two tones through a band-pass). */
export const rim: InstrumentDevice = {
  id: "rim",
  play({ ctx, out, note, when, tune, param }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const tone = param("tone") * t;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = clampHz(ctx, tone);
    band.Q.value = 3;
    band.connect(amp);
    const end = when + decay + 0.01;
    const sources: OscillatorNode[] = [];
    for (const [type, ratio] of [["triangle", 1], ["square", 0.29]] as const) {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.value = clampHz(ctx, tone * ratio);
      osc.connect(band);
      osc.start(when);
      osc.stop(end);
      sources.push(osc);
    }
    amp.gain.linearRampToValueAtTime(level * 1.4, when + 0.0005);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    return handle(when, { sources, nodes: [band], amp, end });
  },
};

/** Shaker: band-passed noise that swells in over a few milliseconds and dies away. */
export const shaker: InstrumentDevice = {
  id: "shaker",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = clampHz(ctx, param("tone") * t);
    band.Q.value = 1.2;
    const attack = Math.min(decay / 2, 0.012 * scale);
    amp.gain.linearRampToValueAtTime(level * 0.8, when + attack);
    amp.gain.exponentialRampToValueAtTime(0.001, when + decay);
    const end = when + decay + 0.01;
    const src = noiseSource(ctx, noise, when, end - when, noiseOffsetOf(note), t);
    src.connect(band).connect(amp);
    return handle(when, { sources: [src], nodes: [band], amp, end });
  },
};

/** Crash: six detuned square waves (the 808's metal) and noise, high-passed, with a long tail. */
export const crash: InstrumentDevice = {
  id: "crash",
  play({ ctx, out, note, when, tune, param, noise }) {
    const level = velocityGain(note.vel);
    const amp = makeAmp(ctx, out, when);
    const t = transpose(note.pitch, tune);
    const scale = timeScaleOf(t);
    const decay = (param("decay") / 1000) * scale;
    const end = when + decay + 0.05;
    const high = ctx.createBiquadFilter();
    high.type = "highpass";
    high.frequency.value = clampHz(ctx, param("tone") * t);
    high.connect(amp);
    const metal = ctx.createGain();
    metal.gain.value = 0.18;
    metal.connect(high);
    const sources: AudioScheduledSourceNode[] = [];
    for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) {
      const osc = ctx.createOscillator();
      osc.type = "square";
      osc.frequency.value = clampHz(ctx, f * 1.7 * t);
      osc.connect(metal);
      osc.start(when);
      osc.stop(end);
      sources.push(osc);
    }
    const wash = ctx.createGain();
    wash.gain.value = 0.7;
    const src = noiseSource(ctx, noise, when, end - when, noiseOffsetOf(note), 1);
    src.connect(wash).connect(high);
    sources.push(src);
    amp.gain.linearRampToValueAtTime(level * 0.6, when + 0.002);
    amp.gain.setTargetAtTime(level * 0.3, when + 0.002, 0.08 * scale);
    amp.gain.setTargetAtTime(0.0001, when + 0.1 * scale, decay / 5);
    return handle(when, { sources, nodes: [high, metal, wash], amp, end });
  },
};
