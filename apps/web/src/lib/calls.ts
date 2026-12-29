import type { Engine } from "./engine";
import type { CallSignal } from "./types";

export type CallState = {
  id: string;
  chatId: string;
  peerId: string;
  video: boolean;
  phase: "ringing-out" | "ringing-in" | "connecting" | "active" | "ended";
  startedAt?: number;
  muted: boolean;
  cameraOff: boolean;
  local: MediaStream | null;
  remote: MediaStream | null;
  message?: string;
};

/*
 * One-to-one calls over WebRTC. The offer and answer travel as end-to-end encrypted messages,
 * so the DTLS fingerprints inside them are authenticated and the server can't sit in the middle.
 */

const iceServers: RTCIceServer[] = import.meta.env.VITE_ICE_SERVERS ? JSON.parse(import.meta.env.VITE_ICE_SERVERS) : [];

/** Another app can hold the camera for a moment, so try twice, then carry on with sound only. */
async function openDevices(video: boolean): Promise<MediaStream> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: video && attempt < 2 });
    } catch (err) {
      const { name } = err as DOMException;
      console.warn("Couldn't open the microphone or camera:", name, (err as Error).message);
      if (name === "NotAllowedError") throw new Error(`Allow ${video ? "camera and microphone" : "microphone"} access in your browser to make calls.`);
      if (attempt >= 2) throw new Error("No working microphone found. Close other apps that may be using it, then try again.");
      await new Promise((done) => setTimeout(done, 400));
    }
  }
}

export class Calls {
  state: CallState | null = null;
  private pc: RTCPeerConnection | null = null;
  private offer = "";
  private timer = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly engine: Engine) {
    engine.onCall = (from, chatId, signal) => void this.handle(from, chatId, signal);
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  snapshot = () => this.state;
  private set(change: Partial<CallState>) {
    if (!this.state) return;
    this.state = { ...this.state, ...change };
    for (const fn of this.listeners) fn();
  }

  private send(signal: CallSignal) {
    const s = this.state!;
    return this.engine.signal(s.chatId, signal, [s.peerId]);
  }

  private async connect(): Promise<RTCPeerConnection> {
    const local = await openDevices(this.state!.video);
    if (!this.state || this.state.phase === "ended") {
      for (const t of local.getTracks()) t.stop();
      throw new Error("Call ended");
    }
    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;
    for (const track of local.getTracks()) pc.addTrack(track, local);
    this.set({ local });
    pc.ontrack = (e) => this.set({ remote: e.streams[0] });
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        clearTimeout(this.timer);
        this.set({ phase: "active", startedAt: this.state?.startedAt ?? Date.now() });
      }
      if (pc.connectionState === "failed") {
        void this.send({ t: "call", call: this.state!.id, op: "end" }).catch(() => {});
        this.finish("Couldn't connect. Your networks may be blocking direct calls.");
      }
    };
    return pc;
  }

  /** Sends one complete description instead of many small candidate messages. */
  private async describe(pc: RTCPeerConnection, description: RTCSessionDescriptionInit): Promise<string> {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== "complete") {
      await new Promise<void>((done) => {
        const timeout = setTimeout(done, 2500);
        pc.addEventListener("icegatheringstatechange", () => {
          if (pc.iceGatheringState !== "complete") return;
          clearTimeout(timeout);
          done();
        });
      });
    }
    return pc.localDescription!.sdp;
  }

  async start(chatId: string, peerId: string, video: boolean) {
    if (this.state && this.state.phase !== "ended") return;
    this.state = {
      id: crypto.randomUUID(), chatId, peerId, video, phase: "ringing-out", muted: false, cameraOff: false, local: null, remote: null,
    };
    this.set({});
    const { id } = this.state;
    try {
      const pc = await this.connect();
      const sdp = await this.describe(pc, await pc.createOffer());
      await this.send({ t: "call", call: id, op: "offer", sdp, video });
      this.timer = window.setTimeout(() => void this.hangUp("No answer"), 40_000);
    } catch (err) {
      if (this.state?.id === id) this.finish((err as Error).message);
    }
  }

  async accept() {
    const { id } = this.state!;
    this.set({ phase: "connecting" });
    try {
      const pc = await this.connect();
      await pc.setRemoteDescription({ type: "offer", sdp: this.offer });
      const sdp = await this.describe(pc, await pc.createAnswer());
      await this.send({ t: "call", call: id, op: "answer", sdp });
    } catch (err) {
      void this.send({ t: "call", call: id, op: "end" }).catch(() => {});
      this.finish((err as Error).message);
    }
  }

  async decline() {
    void this.send({ t: "call", call: this.state!.id, op: "decline" }).catch(() => {});
    this.finish("Call declined", 0);
  }
  async hangUp(message = "Call ended") {
    if (!this.state || this.state.phase === "ended") return;
    void this.send({ t: "call", call: this.state.id, op: "end" }).catch(() => {});
    this.finish(message);
  }

  toggleMute() {
    const muted = !this.state!.muted;
    for (const t of this.state!.local?.getAudioTracks() ?? []) t.enabled = !muted;
    this.set({ muted });
  }
  toggleCamera() {
    const cameraOff = !this.state!.cameraOff;
    for (const t of this.state!.local?.getVideoTracks() ?? []) t.enabled = !cameraOff;
    this.set({ cameraOff });
  }

  private finish(message: string, linger = 2200) {
    clearTimeout(this.timer);
    this.pc?.close();
    this.pc = null;
    for (const t of this.state?.local?.getTracks() ?? []) t.stop();
    this.set({ phase: "ended", message, local: null, remote: null });
    const ended = this.state;
    setTimeout(() => {
      if (this.state !== ended) return;
      this.state = null;
      for (const fn of this.listeners) fn();
    }, linger);
  }

  private async handle(from: string, chatId: string, s: CallSignal) {
    if (from === this.engine.me.userId) {
      // Answered or declined on another of your devices.
      if (this.state?.id === s.call && this.state.phase === "ringing-in") this.finish("Answered on another device", 1200);
      return;
    }
    if (s.op === "offer") {
      if (this.state && this.state.phase !== "ended") {
        void this.engine.signal(chatId, { t: "call", call: s.call, op: "busy" }, [from]).catch(() => {});
        return;
      }
      this.offer = s.sdp;
      this.state = {
        id: s.call, chatId, peerId: from, video: !!s.video, phase: "ringing-in", muted: false, cameraOff: false, local: null, remote: null,
      };
      this.set({});
      this.timer = window.setTimeout(() => this.finish("Missed call"), 45_000);
      return;
    }
    if (this.state?.id !== s.call || this.state.peerId !== from || this.state.phase === "ended") return;
    if (s.op === "answer") {
      clearTimeout(this.timer);
      this.set({ phase: "connecting" });
      await this.pc?.setRemoteDescription({ type: "answer", sdp: s.sdp }).catch(() => this.hangUp("Couldn't connect"));
    } else {
      this.finish(s.op === "busy" ? "On another call" : s.op === "decline" ? "Call declined" : "Call ended");
    }
  }
}
