/**
 * One-to-one WebRTC audio/video calls (SignConnect Phase 3).
 *
 * Ringing goes through the backend Socket.IO gateway; media flows peer-to-peer. Offers and answers are sealed with the
 * chat's end-to-end encryption and signed by the caller's device, so the server can't swap the keys inside them and
 * listen in. Captions and sign translations use a data channel inside the call and never reach the server.
 *
 * Limitations (documented): no TURN server is configured by default, so calls between networks behind
 * strict NATs may fail; no group calls; media is protected by WebRTC's DTLS-SRTP transport encryption
 * between the two browsers (no SFU in the path), but there is no additional app-level end-to-end layer.
 */

import type { Socket } from "socket.io-client";
import { parseProfile, parseTranslation, type CallProfile, type TranslationPayload } from "./captions";

export type { CallMode, CallProfile, TranslationPayload } from "./captions";

/** Seals and opens call setup with the chat's end-to-end encryption (see e2ee.sealCall). */
export type CallSecurity = {
  sealCall(chatId: string, peerId: string, value: unknown): Promise<string>;
  openCall(chatId: string, senderId: string, sealed: string): Promise<unknown>;
};

export type CallPhase = "outgoing" | "incoming" | "connecting" | "active" | "ended";
export type CallMedia = "AUDIO" | "VIDEO";
export type CallPeer = { id: string; name: string; avatarUrl?: string };
export type QualityLevel = "unknown" | "good" | "fair" | "poor";

export type TranslationEntry = { id: string; from: "me" | "peer"; payload: TranslationPayload; at: string };

export type CallSnapshot = {
  phase: CallPhase;
  callId: string | null;
  chatId: string;
  peer: CallPeer;
  media: CallMedia;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  canSwitchCamera: boolean;
  quality: { level: QualityLevel; rttMs?: number; lossPct?: number };
  connectedAt?: number;
  endReason?: string;
  error?: string;
  translations: TranslationEntry[];
  /** Interim (non-final) captions, keyed by sender, shown live and replaced by the final text. */
  interim: { me?: TranslationPayload; peer?: TranslationPayload };
  /** What the other participant shared when the call connected (their sign language, if they sign). */
  peerProfile?: CallProfile;
};

function iceServers(): RTCIceServer[] {
  const raw = import.meta.env.VITE_ICE_SERVERS as string | undefined;
  if (raw) {
    try {
      return JSON.parse(raw) as RTCIceServer[];
    } catch {
      console.error("VITE_ICE_SERVERS is not valid JSON; falling back to public STUN.");
    }
  }
  return [{ urls: "stun:stun.l.google.com:19302" }];
}

const END_REASONS: Record<string, string> = {
  HANGUP: "Call ended",
  DECLINED: "Call declined",
  NO_ANSWER: "No answer",
  CANCELLED: "Call cancelled",
  DISCONNECTED: "The other person disconnected",
  ANSWERED_ELSEWHERE: "Answered on another device",
  PEER_OFFLINE: "They are offline right now",
  BUSY: "They are on another call",
  MEDIA_DENIED: "Camera or microphone permission was denied",
  CONNECTION_FAILED: "Could not connect the call (network)",
  NOT_SECURE: "Call stopped: its security check failed",
  BLOCKED: "You can't call this person (one of you has blocked the other)",
  NOT_AUTHENTICATED: "Your session expired. Please sign in again.",
};

export function describeEndReason(reason?: string) {
  return (reason && END_REASONS[reason]) || reason || "Call ended";
}

type Listener = (s: CallSnapshot | null) => void;

export class CallManager {
  private snap: CallSnapshot | null = null;
  private listeners = new Set<Listener>();
  private pc: RTCPeerConnection | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private statsTimer: number | undefined;
  private restartedIce = false;
  private attached = false;

  private channel: RTCDataChannel | null = null;
  private outbox: string[] = [];
  private assistReported = false;

  constructor(
    private readonly socket: Socket,
    private readonly security: CallSecurity,
  ) {}

  /* ---------------- subscription ---------------- */

  get snapshot() {
    return this.snap;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    fn(this.snap);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private set(patch: Partial<CallSnapshot> | null) {
    this.snap = patch === null ? null : ({ ...(this.snap as CallSnapshot), ...patch } as CallSnapshot);
    for (const l of this.listeners) l(this.snap);
  }

  attach() {
    if (this.attached) return;
    this.attached = true;
    this.socket.on("call:incoming", this.onIncoming);
    this.socket.on("call:accepted", this.onAccepted);
    this.socket.on("call:ended", this.onEnded);
    this.socket.on("call:signal", this.onSignal);
  }

  detach() {
    this.attached = false;
    this.socket.off("call:incoming", this.onIncoming);
    this.socket.off("call:accepted", this.onAccepted);
    this.socket.off("call:ended", this.onEnded);
    this.socket.off("call:signal", this.onSignal);
    if (this.snap && this.snap.phase !== "ended") void this.hangup();
  }

  private emit<T = { ok: boolean; error?: string; callId?: string }>(event: string, payload: unknown): Promise<T> {
    return this.socket.timeout(8000).emitWithAck(event, payload) as Promise<T>;
  }

  /* ---------------- media ---------------- */

  private async getMedia(media: CallMedia) {
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: media === "VIDEO" ? { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" } : false,
    });
  }

  private async countCameras() {
    try {
      return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput").length;
    } catch {
      return 0;
    }
  }

  /* ---------------- outgoing ---------------- */

  async start(chatId: string, media: CallMedia, peer: CallPeer) {
    if (this.snap && this.snap.phase !== "ended") throw new Error("A call is already in progress.");
    this.set({
      phase: "outgoing", callId: null, chatId, peer, media, localStream: null, remoteStream: null,
      micOn: true, camOn: media === "VIDEO", canSwitchCamera: false, quality: { level: "unknown" },
      translations: [], interim: {}, peerProfile: undefined, endReason: undefined, error: undefined,
    });
    let stream: MediaStream;
    try {
      stream = await this.getMedia(media);
    } catch (err) {
      this.end("MEDIA_DENIED", (err as Error).message);
      return;
    }
    this.set({ localStream: stream, canSwitchCamera: media === "VIDEO" && (await this.countCameras()) > 1 });
    let res;
    try {
      res = await this.emit("call:invite", { chatId, media });
    } catch {
      this.end("CONNECTION_FAILED", "The server did not respond.");
      return;
    }
    if (!res.ok) {
      this.end(res.error ?? "FAILED");
      return;
    }
    if (this.snap?.phase === "outgoing") this.set({ callId: res.callId ?? null });
  }

  private onAccepted = async ({ callId }: { callId: string }) => {
    if (!this.snap || this.snap.callId !== callId) return;
    this.set({ phase: "connecting" });
    const pc = this.createPeerConnection();
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.sendDescription(callId, "offer", offer.sdp!);
    } catch (err) {
      console.error("Could not set up the call:", err);
      void this.hangup("NOT_SECURE");
    }
  };

  private async sendDescription(callId: string, type: "offer" | "answer", sdp: string) {
    const s = this.snap!;
    const sealed = await this.security.sealCall(s.chatId, s.peer.id, { callId, type, sdp });
    const res = await this.emit("call:signal", { callId, data: { type, sealed } });
    if (!res.ok) throw new Error(res.error ?? "SIGNAL_REFUSED");
  }

  /** Accepts only a description the other person's own device signed for this exact call. */
  private async openDescription(callId: string, type: "offer" | "answer", sealed: string | undefined): Promise<string> {
    const s = this.snap!;
    const d = (await this.security.openCall(s.chatId, s.peer.id, sealed ?? "")) as { callId?: string; type?: string; sdp?: string };
    if (d.callId !== callId || d.type !== type || typeof d.sdp !== "string") throw new Error("Call setup doesn't belong to this call.");
    return d.sdp;
  }

  /* ---------------- incoming ---------------- */

  private onIncoming = (p: { callId: string; chatId: string; media: CallMedia; from: CallPeer }) => {
    if (this.snap && this.snap.phase !== "ended") {
      void this.emit("call:decline", { callId: p.callId }); // already on a call
      return;
    }
    this.set({
      phase: "incoming", callId: p.callId, chatId: p.chatId, peer: p.from, media: p.media, localStream: null,
      remoteStream: null, micOn: true, camOn: p.media === "VIDEO", canSwitchCamera: false,
      quality: { level: "unknown" }, translations: [], interim: {}, peerProfile: undefined, endReason: undefined, error: undefined,
    });
  };

  async accept(asAudioOnly = false) {
    if (!this.snap || this.snap.phase !== "incoming" || !this.snap.callId) return;
    const media: CallMedia = asAudioOnly ? "AUDIO" : this.snap.media;
    let stream: MediaStream;
    try {
      stream = await this.getMedia(media);
    } catch (err) {
      await this.emit("call:decline", { callId: this.snap.callId }).catch(() => undefined);
      this.end("MEDIA_DENIED", (err as Error).message);
      return;
    }
    this.set({ phase: "connecting", localStream: stream, camOn: media === "VIDEO", canSwitchCamera: media === "VIDEO" && (await this.countCameras()) > 1 });
    this.createPeerConnection(); // must exist before the offer arrives
    const res = await this.emit("call:accept", { callId: this.snap.callId }).catch(() => ({ ok: false, error: "CONNECTION_FAILED" }));
    if (!res.ok) this.end(res.error ?? "FAILED");
  }

  async decline() {
    if (!this.snap?.callId) return;
    await this.emit("call:decline", { callId: this.snap.callId }).catch(() => undefined);
    this.end("DECLINED");
  }

  /* ---------------- peer connection ---------------- */

  private createPeerConnection() {
    this.pc?.close();
    const pc = new RTCPeerConnection({ iceServers: iceServers() });
    this.pc = pc;
    this.pendingIce = [];
    this.restartedIce = false;
    this.outbox = [];
    this.assistReported = false;
    // Agreed in advance on both sides, so no extra negotiation is needed.
    const channel = pc.createDataChannel("captions", { negotiated: true, id: 0 });
    this.channel = channel;
    channel.onopen = () => {
      for (const text of this.outbox.splice(0)) channel.send(text);
    };
    channel.onmessage = (e) => this.onChannel(e.data);
    const local = this.snap?.localStream;
    local?.getTracks().forEach((t) => pc.addTrack(t, local));
    // Make sure we can RECEIVE video even if we only send audio.
    if (this.snap?.media === "VIDEO" && !local?.getVideoTracks().length) pc.addTransceiver("video", { direction: "recvonly" });

    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      this.set({ remoteStream: stream });
    };
    pc.onicecandidate = (e) => {
      if (e.candidate && this.snap?.callId) {
        void this.emit("call:signal", { callId: this.snap.callId, data: { type: "ice", candidate: e.candidate.toJSON() } });
      }
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "connected") {
        this.set({ phase: "active", connectedAt: this.snap?.connectedAt ?? Date.now() });
        this.startStats();
      } else if (st === "disconnected") {
        this.set({ quality: { level: "poor" } });
      } else if (st === "failed") {
        if (!this.restartedIce && this.snap?.callId) {
          this.restartedIce = true;
          pc.restartIce();
        } else {
          void this.hangup("CONNECTION_FAILED");
        }
      }
    };
    return pc;
  }

  private onSignal = async ({ callId, data }: { callId: string; data: { type: string; sealed?: string; candidate?: RTCIceCandidateInit } }) => {
    if (!this.snap || this.snap.callId !== callId || !this.pc) return;
    const pc = this.pc;
    let sdp = "";
    if (data.type === "offer" || data.type === "answer") {
      try {
        sdp = await this.openDescription(callId, data.type, data.sealed);
      } catch (err) {
        console.error("Rejected call setup:", err);
        void this.hangup("NOT_SECURE");
        return;
      }
    }
    try {
      if (data.type === "offer") {
        await pc.setRemoteDescription({ type: "offer", sdp });
        await this.flushIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await this.sendDescription(callId, "answer", answer.sdp!);
      } else if (data.type === "answer") {
        await pc.setRemoteDescription({ type: "answer", sdp });
        await this.flushIce();
      } else if (data.type === "ice" && data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
        else this.pendingIce.push(data.candidate);
      }
    } catch (err) {
      console.error("Call signalling error:", err);
      this.set({ error: `Signalling error: ${(err as Error).message}` });
    }
  };

  private async flushIce() {
    const queued = this.pendingIce;
    this.pendingIce = [];
    for (const c of queued) await this.pc?.addIceCandidate(c);
  }

  private startStats() {
    window.clearInterval(this.statsTimer);
    let lastLost = 0;
    let lastRecv = 0;
    this.statsTimer = window.setInterval(async () => {
      if (!this.pc) return;
      const stats = await this.pc.getStats();
      let rtt: number | undefined;
      let lost = 0;
      let recv = 0;
      stats.forEach((r) => {
        if (r.type === "candidate-pair" && r.state === "succeeded" && r.nominated && typeof r.currentRoundTripTime === "number") rtt = r.currentRoundTripTime * 1000;
        if (r.type === "inbound-rtp" && !r.isRemote) {
          lost += r.packetsLost ?? 0;
          recv += r.packetsReceived ?? 0;
        }
      });
      const dLost = lost - lastLost;
      const dRecv = recv - lastRecv;
      lastLost = lost;
      lastRecv = recv;
      const lossPct = dRecv + dLost > 0 ? (dLost / (dRecv + dLost)) * 100 : 0;
      const level: QualityLevel = rtt === undefined ? "unknown" : rtt < 150 && lossPct < 2 ? "good" : rtt < 400 && lossPct < 8 ? "fair" : "poor";
      this.set({ quality: { level, rttMs: rtt === undefined ? undefined : Math.round(rtt), lossPct: Math.round(lossPct * 10) / 10 } });
    }, 2000);
  }

  /* ---------------- controls ---------------- */

  toggleMic() {
    const s = this.snap;
    if (!s?.localStream) return;
    const on = !s.micOn;
    s.localStream.getAudioTracks().forEach((t) => (t.enabled = on));
    this.set({ micOn: on });
  }

  toggleCamera() {
    const s = this.snap;
    if (!s?.localStream) return;
    const on = !s.camOn;
    s.localStream.getVideoTracks().forEach((t) => (t.enabled = on));
    this.set({ camOn: on });
  }

  async switchCamera() {
    const s = this.snap;
    if (!s?.localStream) return;
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
    if (cams.length < 2) return;
    const current = s.localStream.getVideoTracks()[0];
    const currentId = current?.getSettings().deviceId;
    const nextCam = cams[(cams.findIndex((c) => c.deviceId === currentId) + 1) % cams.length];
    const fresh = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: nextCam.deviceId } } });
    const track = fresh.getVideoTracks()[0];
    await this.pc?.getSenders().find((x) => x.track?.kind === "video")?.replaceTrack(track);
    if (current) {
      s.localStream.removeTrack(current);
      current.stop();
    }
    track.enabled = s.camOn;
    s.localStream.addTrack(track);
    this.set({ localStream: new MediaStream(s.localStream.getTracks()) });
  }

  /** Sends a caption/translation produced on this device to the other participant. */
  async sendTranslation(payload: TranslationPayload) {
    const s = this.snap;
    if (!s?.callId || s.phase !== "active") throw new Error("The call is not connected.");
    this.sendInCall({ kind: "translation", payload });
    this.record("me", payload);
    if (!this.assistReported) {
      this.assistReported = true;
      void this.emit("call:assist", { callId: s.callId }).catch(() => undefined); // call history flag only
    }
  }

  private sendInCall(message: { kind: "translation"; payload: TranslationPayload } | { kind: "profile"; profile: CallProfile }) {
    const text = JSON.stringify(message);
    if (this.channel?.readyState === "open") this.channel.send(text);
    else if (this.channel?.readyState === "connecting") this.outbox.push(text);
    else throw new Error("The call is not connected.");
  }

  private onChannel(data: unknown) {
    if (!this.snap || typeof data !== "string" || data.length > 20_000) return;
    let m: { kind?: string; payload?: unknown; profile?: unknown };
    try {
      m = JSON.parse(data);
    } catch {
      return;
    }
    if (m?.kind === "translation") {
      const payload = parseTranslation(m.payload);
      if (payload) this.record("peer", payload);
    } else if (m?.kind === "profile") {
      const profile = parseProfile(m.profile);
      if (profile) this.set({ peerProfile: profile });
    }
  }

  /** Tells the other side which sign language this user reads (null = does not sign). */
  async sendProfile(profile: CallProfile) {
    const s = this.snap;
    if (!s?.callId || s.phase !== "active") return;
    this.sendInCall({ kind: "profile", profile });
  }

  /** Shows a local interim caption without sending it. */
  setLocalInterim(payload: TranslationPayload | undefined) {
    if (this.snap) this.set({ interim: { ...this.snap.interim, me: payload } });
  }

  private record(from: "me" | "peer", payload: TranslationPayload, at = new Date().toISOString()) {
    if (!this.snap) return;
    if (!payload.final) {
      this.set({ interim: { ...this.snap.interim, [from]: payload } });
      return;
    }
    const entry: TranslationEntry = { id: crypto.randomUUID(), from, payload, at };
    this.set({ translations: [...this.snap.translations, entry].slice(-60), interim: { ...this.snap.interim, [from]: undefined } });
  }

  /* ---------------- ending ---------------- */

  async hangup(reason = "HANGUP") {
    const id = this.snap?.callId;
    if (id) await this.emit("call:end", { callId: id }).catch(() => undefined);
    this.end(reason);
  }

  private onEnded = ({ callId, reason }: { callId: string; reason: string }) => {
    if (!this.snap || this.snap.callId !== callId) return;
    this.end(reason);
  };

  private end(reason: string, error?: string) {
    window.clearInterval(this.statsTimer);
    this.pc?.close();
    this.pc = null;
    this.channel = null;
    this.snap?.localStream?.getTracks().forEach((t) => t.stop());
    if (this.snap) this.set({ phase: "ended", endReason: reason, error, localStream: null, remoteStream: null });
  }

  /** Clears an ended call from the UI. */
  dismiss() {
    if (this.snap?.phase === "ended") this.set(null);
  }
}
