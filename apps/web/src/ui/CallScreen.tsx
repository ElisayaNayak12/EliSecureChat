import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Calls, CallState } from "../lib/calls";
import { duration } from "../lib/format";
import { Avatar, IconButton, useEngine } from "./kit";

function Media({ stream, muted, className }: { stream: MediaStream; muted?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    ref.current!.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} />;
}

export function CallScreen({ calls, call }: { calls: Calls; call: CallState }) {
  const engine = useEngine();
  const peer = engine.people.get(call.peerId);
  const name = peer?.name ?? "Unknown";
  const [, setTick] = useState(0);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current!.open) ref.current!.showModal();
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const status = {
    "ringing-out": "Calling…",
    "ringing-in": call.video ? "Incoming video call" : "Incoming voice call",
    connecting: "Connecting…",
    active: duration((Date.now() - (call.startedAt ?? Date.now())) / 1000),
    ended: call.message ?? "Call ended",
  }[call.phase];

  return (
    <dialog ref={ref} className={`call ${call.video && call.phase === "active" ? "with-video" : ""}`} aria-label={`Call with ${name}`} onCancel={(e) => e.preventDefault()}>
      {call.remote && <Media stream={call.remote} className={call.video ? "remote" : "audio-only"} />}
      {call.video && call.local && !call.cameraOff && <Media stream={call.local} muted className="local" />}
      <div className="call-who">
        <Avatar name={name} id={call.peerId} src={peer?.avatar} size={112} />
        <h2>{name}</h2>
        <p role="status">{status}</p>
      </div>
      <div className="call-controls">
        {call.phase === "ringing-in" ? (
          <>
            <IconButton label="Decline" className="round hang-up" onClick={() => void calls.decline()}><PhoneOff /></IconButton>
            <IconButton label="Answer" className="round answer" onClick={() => void calls.accept()}>{call.video ? <Video /> : <Phone />}</IconButton>
          </>
        ) : call.phase !== "ended" ? (
          <>
            <IconButton label={call.muted ? "Unmute microphone" : "Mute microphone"} className="round" aria-pressed={call.muted} disabled={!call.local} onClick={() => calls.toggleMute()}>{call.muted ? <MicOff /> : <Mic />}</IconButton>
            {call.video && <IconButton label={call.cameraOff ? "Turn camera on" : "Turn camera off"} className="round" aria-pressed={call.cameraOff} disabled={!call.local} onClick={() => calls.toggleCamera()}>{call.cameraOff ? <VideoOff /> : <Video />}</IconButton>}
            <IconButton label="Hang up" className="round hang-up" onClick={() => void calls.hangUp()}><PhoneOff /></IconButton>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
