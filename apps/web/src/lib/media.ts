import type { FileRef } from "./types";

type Prepared = { bytes: Uint8Array; info: Omit<FileRef, "id" | "key" | "size"> };

const toBytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob>((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("Couldn't read that image."))), type, quality));

function draw(source: CanvasImageSource, width: number, height: number, sx = 0, sy = 0, sw?: number, sh?: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  if (sw && sh) ctx.drawImage(source, sx, sy, sw, sh, 0, 0, width, height);
  else ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

/** Photos are redrawn before sending, which drops hidden data such as the GPS location and camera serial number. */
export async function prepareFile(file: File): Promise<Prepared> {
  const mime = file.type || "application/octet-stream";
  if (/^image\/(jpeg|png|webp|heic|avif)$/.test(mime)) {
    const image = await createImageBitmap(file).catch(() => null);
    if (image) {
      const scale = Math.min(1, 2560 / Math.max(image.width, image.height));
      const width = Math.round(image.width * scale);
      const height = Math.round(image.height * scale);
      const blob = await toBlob(draw(image, width, height), "image/webp", 0.86);
      image.close();
      return { bytes: await toBytes(blob), info: { name: file.name.replace(/\.\w+$/, "") + ".webp", mime: blob.type, width, height } };
    }
  }
  return { bytes: await toBytes(file), info: { name: file.name, mime } };
}

export async function makeAvatar(file: File): Promise<string> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error("That file isn't an image this browser can open.");
  const side = Math.min(image.width, image.height);
  const canvas = draw(image, 256, 256, (image.width - side) / 2, (image.height - side) / 2, side, side);
  image.close();
  return canvas.toDataURL("image/jpeg", 0.82);
}

export class Recorder {
  private chunks: Blob[] = [];
  private readonly levels: number[] = [];
  private readonly started = Date.now();
  private sampler = 0;

  private constructor(
    private readonly stream: MediaStream,
    private readonly recorder: MediaRecorder,
    private readonly audio: AudioContext,
  ) {}

  static async start(): Promise<Recorder> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {
      throw new Error("Allow microphone access to record voice messages.");
    });
    const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
    const audio = new AudioContext();
    const self = new Recorder(stream, new MediaRecorder(stream, type ? { mimeType: type } : undefined), audio);
    const analyser = audio.createAnalyser();
    audio.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    self.sampler = window.setInterval(() => {
      analyser.getByteTimeDomainData(data);
      self.levels.push(Math.max(...data.map((v) => Math.abs(v - 128))) / 128);
    }, 80);
    self.recorder.ondataavailable = (e) => self.chunks.push(e.data);
    self.recorder.start();
    return self;
  }

  get seconds() {
    return (Date.now() - this.started) / 1000;
  }
  private close() {
    clearInterval(this.sampler);
    for (const t of this.stream.getTracks()) t.stop();
    void this.audio.close();
  }
  cancel() {
    this.recorder.stop();
    this.close();
  }
  async finish(): Promise<Prepared> {
    const seconds = this.seconds;
    await new Promise<void>((done) => {
      this.recorder.onstop = () => done();
      this.recorder.stop();
    });
    this.close();
    const bars = 40;
    const peaks = Array.from({ length: bars }, (_, i) => {
      const from = Math.floor((i * this.levels.length) / bars);
      const to = Math.max(from + 1, Math.floor(((i + 1) * this.levels.length) / bars));
      return Math.round(Math.max(0.05, ...this.levels.slice(from, to)) * 100) / 100;
    });
    const mime = this.recorder.mimeType.split(";")[0] || "audio/webm";
    return { bytes: await toBytes(new Blob(this.chunks)), info: { name: "Voice message", mime, voice: { seconds, peaks } } };
  }
}
