// Microphone capture for voice search. Records mono 16 kHz audio, stops by
// itself after a pause once speech was heard, and hands the samples to the
// engine, which transcribes them on this computer.

const RATE = 16000;
const MAX_SECONDS = 30;
const PAUSE_MS = 1300;

export type RecorderEvents = {
  level?: (rms: number) => void;
  autoStop?: () => void;
};

export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private heard = false;
  private quietSince = 0;
  private started = 0;

  async start(ev: RecorderEvents = {}) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    // Chromium resamples to the rate asked for here.
    this.ctx = new AudioContext({ sampleRate: RATE });
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = this.ctx.createScriptProcessor(2048, 1, 1);
    this.chunks = [];
    this.heard = false;
    this.started = performance.now();
    this.quietSince = 0;
    let floor = 0.004;
    this.node.onaudioprocess = (e) => {
      const data = new Float32Array(e.inputBuffer.getChannelData(0));
      this.chunks.push(data);
      let sum = 0;
      for (const v of data) sum += v * v;
      const rms = Math.sqrt(sum / data.length);
      ev.level?.(rms);
      const now = performance.now();
      // Follow the room's noise during the first moments, then detect speech above it.
      if (now - this.started < 300) floor = Math.max(floor, rms * 1.5);
      if (rms > floor * 2.5 + 0.006) { this.heard = true; this.quietSince = 0; }
      else if (this.heard && !this.quietSince) this.quietSince = now;
      if ((this.heard && this.quietSince && now - this.quietSince > PAUSE_MS) || now - this.started > MAX_SECONDS * 1000) {
        ev.autoStop?.();
      }
    };
    src.connect(this.node);
    this.node.connect(this.ctx.destination);
  }

  get active() { return this.ctx !== null; }

  async stop(): Promise<Int16Array> {
    const heard = this.heard;
    this.release();
    if (!heard) return new Int16Array(0);
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const out = new Int16Array(total);
    let i = 0;
    for (const c of this.chunks) for (const v of c) out[i++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    this.chunks = [];
    return out;
  }

  cancel() {
    this.release();
    this.chunks = [];
  }

  private release() {
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.node = null;
    this.stream = null;
    this.ctx = null;
  }
}

function toBase64(pcm: Int16Array) {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function transcribe(pcm: Int16Array, lang: string) {
  const r = await window.tansu.call<{ text: string; ms: number }>("transcribe", { audio: toBase64(pcm), lang });
  return r.text;
}

export const voiceLang = () => {
  try { return localStorage.getItem("voiceLang") || "auto"; } catch { return "auto"; }
};
