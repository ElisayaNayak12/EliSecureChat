import { ArrowUp, Check, Mic, Paperclip, Pencil, Reply, Smile, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { duration, preview } from "../lib/format";
import { Recorder } from "../lib/media";
import type { Chat, Message } from "../lib/types";
import { IconButton, useAction, useEngine } from "./kit";

const EMOJI =
  "😀 😂 🤣 😊 😍 😘 😎 🤔 😅 😉 🙂 🙃 😴 😢 😭 😡 😱 🥳 🤯 😇 🤝 👍 👎 👏 🙏 💪 👋 🤞 👌 🔥 ✨ 🎉 ❤️ 🧡 💛 💚 💙 💔 ⭐ ✅ ❌ ⚡ ☕ 🍕 🎂 🌧️ ☀️ 🌙".split(" ");

export function Composer({ chat, reply, editing, onCancel, onEditLast, onFiles }: {
  chat: Chat;
  reply: Message | null;
  editing: Message | null;
  onCancel: () => void;
  onEditLast: () => void;
  onFiles: (files: File[]) => void;
}) {
  const engine = useEngine();
  const [, run] = useAction();
  const [text, setText] = useState(chat.draft);
  const [emoji, setEmoji] = useState(false);
  const [recorder, setRecorder] = useState<Recorder | null>(null);
  const [, setTick] = useState(0);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const typingUntil = useRef(0);
  const latest = useRef(text);
  latest.current = editing ? "" : text;

  useEffect(() => {
    if (matchMedia("(pointer: fine)").matches) input.current?.focus();
    return () => {
      if (latest.current !== (engine.chats.get(chat.id)?.draft ?? "")) void engine.updateChat(chat.id, { draft: latest.current });
    };
  }, []);
  useEffect(() => {
    if (editing) setText(editing.text);
    if (editing || reply) input.current?.focus();
  }, [editing?.id, reply?.id]);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [text, recorder]);
  useEffect(() => {
    if (!recorder) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [recorder]);
  useEffect(() => {
    if (!emoji) return;
    const close = (e: PointerEvent) => (e.target as Element).closest(".emoji-area") || setEmoji(false);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [emoji]);

  const change = (value: string) => {
    setText(value);
    if (value && !editing && Date.now() > typingUntil.current) {
      typingUntil.current = Date.now() + 4000;
      engine.sendTyping(chat.id, true);
    }
  };
  const cancel = () => {
    if (editing) setText("");
    onCancel();
  };
  const submit = () => {
    const value = text.trim();
    if (!value) return;
    setText("");
    setEmoji(false);
    typingUntil.current = 0;
    engine.sendTyping(chat.id, false);
    onCancel();
    if (editing) {
      if (value !== editing.text) void run(() => engine.edit(editing, value));
    } else void run(() => engine.send(chat.id, value, { reply: reply?.id }));
  };
  const insert = (e: string) => {
    const el = input.current!;
    const at = el.selectionStart;
    change(text.slice(0, at) + e + text.slice(el.selectionEnd));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + e.length, at + e.length);
    });
  };

  if (recorder) {
    return (
      <div className="composer recording">
        <IconButton label="Discard recording" onClick={() => { recorder.cancel(); setRecorder(null); }}><Trash2 /></IconButton>
        <p role="status"><i className="record-dot" /> Recording {duration(recorder.seconds)}</p>
        <IconButton label="Send voice message" className="send" onClick={() => {
          setRecorder(null);
          void run(async () => {
            const { bytes, info } = await recorder.finish();
            await engine.sendFile(chat.id, bytes, info);
          });
        }}><ArrowUp /></IconButton>
      </div>
    );
  }

  const context = editing ?? reply;
  return (
    <>
      {context && (
        <div className="composer-context">
          {editing ? <Pencil aria-hidden /> : <Reply aria-hidden />}
          <span><strong>{editing ? "Editing" : `Replying to ${engine.name(context.from)}`}</strong>{preview(context)}</span>
          <IconButton label="Cancel" onClick={cancel}><X /></IconButton>
        </div>
      )}
      <div className="composer">
        <IconButton label="Attach a file" onClick={() => picker.current!.click()} disabled={!!editing}><Paperclip /></IconButton>
        <input ref={picker} type="file" multiple hidden onChange={(e) => { onFiles([...e.target.files!]); e.target.value = ""; }} />
        <textarea
          ref={input} rows={1} value={text} placeholder="Message" aria-label="Message" dir="auto"
          onChange={(e) => change(e.target.value)}
          onPaste={(e) => {
            const files = [...e.clipboardData.files];
            if (files.length) { e.preventDefault(); onFiles(files); }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(pointer: fine)").matches) { e.preventDefault(); submit(); }
            if (e.key === "Escape" && context) { e.stopPropagation(); cancel(); }
            if (e.key === "ArrowUp" && !text) { e.preventDefault(); onEditLast(); }
          }}
        />
        <div className="emoji-area">
          <IconButton label="Emoji" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}><Smile /></IconButton>
          {emoji && <div className="emoji-grid">{EMOJI.map((e) => <button type="button" key={e} aria-label={`Insert ${e}`} onClick={() => insert(e)}>{e}</button>)}</div>}
        </div>
        {text.trim() || editing ? (
          <IconButton label={editing ? "Save edit" : "Send"} className="send" onClick={submit} disabled={!text.trim()}>{editing ? <Check /> : <ArrowUp />}</IconButton>
        ) : (
          <IconButton label="Record a voice message" onClick={() => void run(async () => setRecorder(await Recorder.start()))}><Mic /></IconButton>
        )}
      </div>
    </>
  );
}
