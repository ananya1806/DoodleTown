"use client";
// The town soundtrack: the nearest buildings' loops, mixed by distance from the center of the screen.
// Tone.js is loaded on demand (browsers only allow audio after a click anyway).
import type { Building, BuildingSound, Instrument } from "@doodle/shared";

type ToneT = typeof import("tone");
type Synthish = { triggerAttackRelease: (note: string, dur: string, time?: number) => unknown; connect: (n: any) => unknown; dispose: () => unknown };
type Voice = { synth: Synthish; panner: any; gain: any; seq: any };

const MAX_VOICES = 6;
const NOTE_LEN: Record<BuildingSound["subdivision"], string> = { "4n": "8n", "8n": "16n", "16n": "32n" };

function makeInstrument(Tone: ToneT, kind: Instrument): Synthish {
  switch (kind) {
    case "pluck": return new Tone.PluckSynth({ resonance: 0.92, volume: -2 });
    case "bell": return new Tone.FMSynth({ harmonicity: 3.01, modulationIndex: 8, volume: -12,
      envelope: { attack: 0.001, decay: 0.8, sustain: 0, release: 0.6 }, modulationEnvelope: { attack: 0.002, decay: 0.3, sustain: 0, release: 0.2 } });
    case "organ": return new Tone.AMSynth({ harmonicity: 2, volume: -10, envelope: { attack: 0.02, decay: 0.3, sustain: 0.3, release: 0.3 } });
    case "pad": return new Tone.Synth({ oscillator: { type: "sine" }, volume: -6, envelope: { attack: 0.15, decay: 0.4, sustain: 0.3, release: 0.8 } });
    case "buzz": return new Tone.Synth({ oscillator: { type: "square" }, volume: -18, envelope: { attack: 0.003, decay: 0.12, sustain: 0, release: 0.08 } });
    default: return new Tone.Synth({ oscillator: { type: "triangle" }, volume: -4, envelope: { attack: 0.002, decay: 0.35, sustain: 0, release: 0.15 } });
  }
}

export class Soundscape {
  private Tone: ToneT | null = null;
  private master: any = null;
  private voices = new Map<string, Voice>();
  private buildings: Building[] = [];
  private view = { cx: 0, cy: 0, radius: 4 };
  enabled = false;
  /** Called with the ids of the buildings currently audible. */
  onChange: (playing: string[]) => void = () => {};

  private async load() {
    this.Tone ??= await import("tone");
    await this.Tone.start();
    this.master ??= new this.Tone.Volume(-6).toDestination();
    const tr = this.Tone.getTransport();
    tr.bpm.value = 92;
    if (tr.state !== "started") tr.start("+0.05");
    return this.Tone;
  }

  async enable() { await this.load(); this.enabled = true; this.update(); }

  disable() {
    this.enabled = false;
    for (const id of [...this.voices.keys()]) this.drop(id, 0.15);
    this.onChange([]);
  }

  setBuildings(bs: Building[]) { this.buildings = bs.filter((b) => b.status === "live" && b.sound); this.update(); }

  /** View center in plot units, and how many plots fit from the center to the screen edge. */
  setView(cx: number, cy: number, halfWidthPlots: number) {
    this.view = { cx, cy, radius: Math.min(6, Math.max(1.5, halfWidthPlots * 0.7)) };
    this.update();
  }

  /** Play one building's loop once, on its own (from the resident card). */
  async playOnce(sound: BuildingSound) {
    const Tone = await this.load();
    const synth = makeInstrument(Tone, sound.instrument);
    synth.connect(this.master);
    const step = Tone.Time(sound.subdivision).toSeconds();
    const t0 = Tone.now() + 0.05;
    sound.pattern.forEach((n, i) => n && synth.triggerAttackRelease(n, NOTE_LEN[sound.subdivision], t0 + i * step));
    setTimeout(() => synth.dispose(), (sound.pattern.length * step + 2) * 1000);
  }

  private update() {
    if (!this.enabled || !this.Tone) return;
    const { cx, cy, radius } = this.view;
    const near = this.buildings
      .map((b) => ({ b, d: Math.hypot(b.x + 0.5 - cx, b.y + 0.5 - cy) }))
      .filter((x) => x.d < radius)
      .sort((p, q) => p.d - q.d)
      .slice(0, MAX_VOICES);
    const keep = new Set(near.map((x) => x.b.id));
    for (const id of [...this.voices.keys()]) if (!keep.has(id)) this.drop(id, 0.5);
    for (const { b, d } of near) {
      const v = this.voices.get(b.id) ?? this.start(b);
      v.gain.gain.rampTo(Math.pow(1 - d / radius, 1.5), 0.3);       // louder as it nears the center
      v.panner.pan.rampTo(Math.max(-0.8, Math.min(0.8, (b.x + 0.5 - cx) / radius)), 0.3); // left/right
    }
    this.onChange(near.map((x) => x.b.id));
  }

  private start(b: Building): Voice {
    const Tone = this.Tone!, s = b.sound!;
    const gain = new Tone.Gain(0).connect(this.master);
    const panner = new Tone.Panner(0).connect(gain);
    const synth = makeInstrument(Tone, s.instrument);
    synth.connect(panner);
    const seq = new Tone.Sequence((time, note) => { if (note) synth.triggerAttackRelease(note as string, NOTE_LEN[s.subdivision], time); },
      s.pattern, s.subdivision);
    seq.loop = true;
    seq.start("@1m"); // start on the next bar so every loop stays in time with the others
    const v = { synth, panner, gain, seq };
    this.voices.set(b.id, v);
    return v;
  }

  private drop(id: string, fade: number) {
    const v = this.voices.get(id);
    if (!v) return;
    this.voices.delete(id);
    v.gain.gain.rampTo(0, fade);
    setTimeout(() => { v.seq.dispose(); v.synth.dispose(); v.panner.dispose(); v.gain.dispose(); }, (fade + 0.3) * 1000);
  }
}
