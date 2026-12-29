import { Check, CheckCheck, ChevronDown, CircleAlert, Clock, FileText, KeyRound, Pause, Play, Timer } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { clock, duration, preview, size } from "../lib/format";
import type { Chat, FileRef, Message } from "../lib/types";
import { type Anchor, IconButton, useEngine } from "./kit";

export function Receipt({ chat, message: m }: { chat: Chat; message: Message }) {
  const engine = useEngine();
  if (m.status === "sending") return <Clock className="receipt" aria-label="Sending" />;
  if (m.status === "failed") return <CircleAlert className="receipt failed" aria-label="Not sent" />;
  const others = chat.members.filter((x) => x.id !== engine.me.userId).length;
  if (others && m.read.length >= others) return <CheckCheck className="receipt read" aria-label="Read" />;
  if (others && m.delivered.length >= others) return <CheckCheck className="receipt" aria-label="Delivered" />;
  return <Check className="receipt" aria-label="Sent" />;
}

/** Turns bare links into anchors. Everything else stays plain text, so nothing can inject markup. */
function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g).map((part, i) =>
    i % 2 ? <a key={i} href={part} target="_blank" rel="noopener noreferrer nofollow">{part}</a> : part,
  );
}

export function Bubble({ chat, m, first, last, focused, onMenu, onJump, onOpenImage }: {
  chat: Chat;
  m: Message;
  first: boolean;
  last: boolean;
  focused: boolean;
  onMenu: (m: Message, at: Anchor) => void;
  onJump: (id: string) => void;
  onOpenImage: (file: FileRef) => void;
}) {
  const engine = useEngine();
  const ref = useRef<HTMLDivElement>(null);
  const press = useRef(0);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: "center" });
  }, [focused]);

  if (m.notice) {
    return <div className={`notice ${m.notice}`} role="note"><span>{m.notice === "key" && <KeyRound aria-hidden />}{m.text}</span></div>;
  }
  const mine = m.from === engine.me.userId;
  const replied = engine.message(m.reply);
  const reactions = Object.entries(m.reactions).reduce<Record<string, string[]>>((all, [user, emoji]) => {
    (all[emoji] ??= []).push(user);
    return all;
  }, {});
  const jumbo = !m.file && !m.reply && /^(\p{Extended_Pictographic}(\p{Emoji_Modifier}|️|‍\p{Extended_Pictographic})*){1,3}$/u.test(m.text.trim());
  const image = m.file?.mime.startsWith("image/") && m.file;
  const hold = (e: React.TouchEvent) => {
    const { clientX: x, clientY: y } = e.touches[0];
    press.current = window.setTimeout(() => onMenu(m, { x, y }), 450);
  };
  const release = () => clearTimeout(press.current);

  return (
    <div ref={ref} className={`line ${mine ? "mine" : "theirs"} ${first ? "first" : ""} ${last ? "last" : ""} ${focused ? "focused" : ""}`}>
      <div
        className={`bubble ${jumbo ? "jumbo" : ""} ${image ? "has-image" : ""} ${m.deleted ? "deleted" : ""}`}
        onContextMenu={(e) => { e.preventDefault(); onMenu(m, { x: e.clientX, y: e.clientY }); }}
        onTouchStart={hold} onTouchMove={release} onTouchEnd={release}
      >
        {chat.type === "group" && !mine && first && <strong className="sender">{engine.name(m.from)}</strong>}
        {m.reply && (
          <button type="button" className="quote" onClick={() => onJump(m.reply!)} disabled={!replied}>
            <strong>{replied ? engine.name(replied.from) : "Earlier message"}</strong>
            <span>{replied ? preview(replied) : "Not on this device"}</span>
          </button>
        )}
        {m.file && (image ? <Picture file={image} onOpen={() => onOpenImage(image)} /> : m.file.voice ? <Voice file={m.file} /> : <Attachment file={m.file} />)}
        {(m.text || m.deleted) && <p dir="auto">{m.deleted ? "Message deleted" : linkify(m.text)}</p>}
        <span className="meta">
          {m.ttl ? <Timer aria-label="Disappearing message" /> : null}
          {m.edited && "Edited "}
          <time dateTime={new Date(m.ts).toISOString()}>{clock(m.ts)}</time>
          {mine && !m.deleted && <Receipt chat={chat} message={m} />}
        </span>
        <IconButton label="Message options" className="bubble-menu" onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          onMenu(m, { x: box.left, y: box.bottom + 4 });
        }}><ChevronDown /></IconButton>
      </div>
      {Object.keys(reactions).length > 0 && (
        <div className="reactions">
          {Object.entries(reactions).map(([emoji, users]) => (
            <button
              key={emoji} type="button" aria-pressed={users.includes(engine.me.userId)} title={users.map((u) => engine.name(u)).join(", ")}
              onClick={() => void engine.react(m, emoji).catch(() => {})}
            >
              {emoji}{users.length > 1 && <span>{users.length}</span>}
            </button>
          ))}
        </div>
      )}
      {m.status === "failed" && (
        <button type="button" className="retry" onClick={() => void engine.retry(m).catch(() => {})}>Not sent. Try again</button>
      )}
    </div>
  );
}

export function useFileUrl(file: FileRef) {
  const engine = useEngine();
  const [state, setState] = useState<{ url?: string; failed?: boolean }>({});
  useEffect(() => {
    let live = true;
    engine.fileUrl(file).then((url) => live && setState({ url }), () => live && setState({ failed: true }));
    return () => {
      live = false;
    };
  }, [engine, file.id]);
  return state;
}

function Picture({ file, onOpen }: { file: FileRef; onOpen: () => void }) {
  const { url, failed } = useFileUrl(file);
  const width = file.width ?? 320;
  const height = file.height ?? 240;
  const shown = Math.min(340, width, (width / height) * 380);
  return (
    <button type="button" className="picture" onClick={onOpen} disabled={!url} style={{ width: shown, aspectRatio: `${width} / ${height}` }} aria-label="Open photo">
      {url && <img src={url} alt={file.name} />}
      {failed && <span>This photo has expired</span>}
    </button>
  );
}

function Attachment({ file }: { file: FileRef }) {
  const engine = useEngine();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const save = async () => {
    setState("busy");
    try {
      const a = document.createElement("a");
      a.href = await engine.fileUrl(file);
      a.download = file.name;
      a.click();
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <button type="button" className="attachment" onClick={save} disabled={state === "busy"}>
      <FileText aria-hidden />
      <span>
        <strong>{file.name}</strong>
        <small>{state === "busy" ? "Decrypting…" : state === "failed" ? "This file has expired" : `${size(file.size)} · Save`}</small>
      </span>
    </button>
  );
}

function Voice({ file }: { file: FileRef }) {
  const engine = useEngine();
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const { seconds, peaks } = file.voice!;
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = async () => {
    if (!audio.current) {
      const a = new Audio(await engine.fileUrl(file));
      a.ontimeupdate = () => setAt(a.currentTime);
      a.onended = () => { setPlaying(false); setAt(0); };
      a.onpause = () => setPlaying(false);
      a.onplay = () => setPlaying(true);
      audio.current = a;
    }
    if (playing) audio.current.pause();
    else await audio.current.play();
  };
  return (
    <div className="voice">
      <IconButton label={playing ? "Pause voice message" : "Play voice message"} onClick={() => void toggle().catch(() => {})}>{playing ? <Pause /> : <Play />}</IconButton>
      <svg viewBox={`0 0 ${peaks.length * 5} 32`} aria-hidden>
        {peaks.map((p, i) => {
          const h = Math.max(3, Math.min(1, p) * 30);
          return <rect key={i} x={i * 5} y={16 - h / 2} width="3" height={h} rx="1.500" className={i / peaks.length < at / seconds ? "played" : ""} />;
        })}
      </svg>
      <span className="voice-time">{duration(playing || at ? at : seconds)}</span>
    </div>
  );
}
