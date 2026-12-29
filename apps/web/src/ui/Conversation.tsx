import { ArrowDown, ArrowLeft, BadgeCheck, Copy, Info, Pencil, Phone, Pin, PinOff, Reply, Timer, Trash2, Video, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { explain } from "../lib/api";
import { TIMERS } from "../lib/engine";
import { day, presenceText, preview } from "../lib/format";
import { prepareFile } from "../lib/media";
import { envelopePattern, seedFrom } from "../lib/pattern";
import type { Chat, FileRef, Message } from "../lib/types";
import { Bubble, useFileUrl } from "./Bubble";
import { Composer } from "./Composer";
import { Details } from "./Details";
import { type Anchor, Avatar, Button, Confirm, type Confirmation, IconButton, Menu, type MenuItem, useAction, useEngine, useToast } from "./kit";

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const PAGE = 80;

export function useDark() {
  const engine = useEngine();
  const [system, setSystem] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: dark)");
    const update = () => setSystem(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const { theme } = engine.me.settings;
  return theme === "system" ? system : theme === "dark";
}

export function useChatPattern(chat: Chat) {
  const engine = useEngine();
  const dark = useDark();
  const peer = engine.peer(chat);
  return useMemo(() => {
    const seed = peer ? (engine.safetyNumber(peer) ?? seedFrom(chat.id)) : seedFrom(chat.id);
    return envelopePattern(seed, dark ? "rgba(140,162,220,.17)" : "rgba(38,62,128,.17)");
  }, [peer?.key, chat.id, dark]);
}

export function Conversation({ chat, focusMessage, onBack, onCall }: {
  chat: Chat;
  focusMessage: string | null;
  onBack: () => void;
  onCall: (video: boolean) => void;
}) {
  const engine = useEngine();
  const toast = useToast();
  const [busy, run] = useAction();
  const pattern = useChatPattern(chat);
  const peer = engine.peer(chat);
  const title = engine.title(chat);
  const messages = engine.messages.get(chat.id) ?? [];
  const [limit, setLimit] = useState(PAGE);
  const [details, setDetails] = useState(false);
  const [reply, setReply] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [menu, setMenu] = useState<{ m: Message; at: Anchor } | null>(null);
  const [ask, setAsk] = useState<Confirmation | null>(null);
  const [focus, setFocus] = useState<string | null>(focusMessage);
  const [image, setImage] = useState<FileRef | null>(null);
  const [dragging, setDragging] = useState(false);
  const [away, setAway] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  useEffect(() => {
    if (peer && !peer.key) void engine.ensureKey(peer.id).catch(() => {});
  }, [engine, peer?.id, peer?.key]);

  const jump = (id: string) => {
    const index = messages.findIndex((m) => m.id === id);
    if (index < 0) return;
    setLimit((n) => Math.max(n, messages.length - index + 20));
    setFocus(null);
    requestAnimationFrame(() => setFocus(id));
  };
  useEffect(() => {
    if (focusMessage) jump(focusMessage);
  }, [focusMessage]);
  useEffect(() => {
    if (!focus) return;
    const t = setTimeout(() => setFocus(null), 1800);
    return () => clearTimeout(t);
  }, [focus]);

  const typing = [...(engine.typing.get(chat.id)?.keys() ?? [])];
  const newest = messages.at(-1);
  useLayoutEffect(() => {
    const el = scroller.current!;
    if (!focus && (stuck.current || newest?.from === engine.me.userId)) el.scrollTop = el.scrollHeight;
  }, [newest?.id, typing.length, chat.id]);
  // Keep the newest message in view when the composer grows or the keyboard opens.
  useEffect(() => {
    const el = scroller.current!;
    const observer = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current!;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    stuck.current = distance < 80;
    setAway(distance > 400);
    if (el.scrollTop < 200 && limit < messages.length) {
      const before = el.scrollHeight - el.scrollTop;
      setLimit(limit + PAGE);
      requestAnimationFrame(() => (el.scrollTop = el.scrollHeight - before));
    }
  };

  const sendFiles = async (files: Iterable<File>) => {
    for (const file of files) {
      if (file.size > 50 * 1024 * 1024) {
        toast(`${file.name} is over the 50 MB limit.`);
        continue;
      }
      await run(async () => {
        const { bytes, info } = await prepareFile(file);
        await engine.sendFile(chat.id, bytes, info, "", reply?.id);
        setReply(null);
      });
    }
  };

  const actions = (m: Message): MenuItem[] => {
    const mine = m.from === engine.me.userId;
    const removeLocal: MenuItem = { label: "Delete for me", icon: <Trash2 />, danger: true, run: () => void engine.removeMessages([m]) };
    if (m.deleted || chat.gone) return [removeLocal];
    return [
      { label: "Reply", icon: <Reply />, run: () => { setEditing(null); setReply(m); } },
      ...(m.text ? [{ label: "Copy text", icon: <Copy />, run: () => void navigator.clipboard.writeText(m.text) }] : []),
      ...(mine && m.text && m.status === "sent" ? [{ label: "Edit", icon: <Pencil />, run: () => { setReply(null); setEditing(m); } }] : []),
      { label: chat.pinned === m.id ? "Unpin" : "Pin", icon: chat.pinned === m.id ? <PinOff /> : <Pin />, run: () => void run(() => engine.pin(chat.id, chat.pinned === m.id ? null : m.id)) },
      removeLocal,
      ...(mine && m.status === "sent" ? [{
        label: "Delete for everyone", icon: <Trash2 />, danger: true,
        run: () => setAsk({
          title: "Delete for everyone?", action: "Delete for everyone", danger: true, run: () => engine.deleteForEveryone(m),
          body: "It will be removed from everyone's devices. Someone may already have read or copied it.",
        }),
      }] : []),
    ];
  };

  const pinned = engine.message(chat.pinned);
  const visible = messages.slice(-limit);
  const subtitle = typing.length ? (chat.type === "group" ? `${engine.name(typing[0]).split(" ")[0]} is typing…` : "Typing…")
    : chat.type === "group" ? `${chat.members.length} people` : presenceText(peer?.presence) || (peer ? `@${peer.username}` : "");
  const blocked = !!peer && engine.me.blocked.includes(peer.id);
  const erasing = chat.eraseAskedBy && chat.eraseAskedBy !== engine.me.userId;

  let foot;
  if (chat.gone) foot = <p className="foot-note">You can read this chat but not reply.</p>;
  else if (blocked) {
    foot = (
      <div className="foot-card">
        <p>You blocked {title}.</p>
        <Button busy={busy} onClick={() => run(() => engine.setBlocked(peer.id, false))}>Unblock</Button>
      </div>
    );
  } else if (!chat.accepted) {
    foot = (
      <div className="foot-card">
        <p>
          {chat.type === "group" ? "Someone added you to this group." : `${title} (@${peer?.username}) wants to message you.`} They won't know
          you've read this unless you accept.
        </p>
        <div className="button-pair">
          {peer && <Button tone="danger" busy={busy} onClick={() => run(async () => { await engine.setBlocked(peer.id, true); await engine.deleteChat(chat.id); })}>Block</Button>}
          <Button busy={busy} onClick={() => run(() => engine.deleteChat(chat.id))}>{chat.type === "group" ? "Leave" : "Delete"}</Button>
          <Button tone="primary" onClick={() => run(async () => { await engine.updateChat(chat.id, { accepted: true }); await engine.markRead(chat.id); })}>Accept</Button>
        </div>
      </div>
    );
  } else if (peer?.keyChanged) {
    foot = (
      <div className="foot-card warning">
        <p>
          <strong>{title}'s security key changed.</strong> This happens when someone resets their account. It could also mean someone is
          impersonating them. Check with them another way before you continue.
        </p>
        <div className="button-pair">
          <Button onClick={() => setDetails(true)}>Compare numbers</Button>
          <Button tone="primary" onClick={() => run(() => engine.acknowledgeKey(peer.id))}>Continue anyway</Button>
        </div>
      </div>
    );
  } else {
    foot = (
      <Composer
        chat={chat} reply={reply} editing={editing} onFiles={(files) => void sendFiles(files)}
        onCancel={() => { setReply(null); setEditing(null); }}
        onEditLast={() => {
          const m = messages.findLast((x) => x.from === engine.me.userId && x.text && !x.deleted && x.status === "sent");
          if (m) setEditing(m);
        }}
      />
    );
  }

  return (
    <>
      <main
        className="conversation"
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }}
        onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node) || setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); if (chat.accepted && !chat.gone) void sendFiles([...e.dataTransfer.files]); }}
      >
        <header className="conversation-top">
          <IconButton label="Back to chats" className="only-small" onClick={onBack}><ArrowLeft /></IconButton>
          <button type="button" className="conversation-who" onClick={() => setDetails(!details)} aria-expanded={details}>
            <Avatar name={title} id={peer?.id ?? chat.id} src={peer?.avatar} size={40} />
            <span>
              <strong>{title}{peer?.verified && <BadgeCheck className="verified" aria-label="Verified" />}</strong>
              <small className={typing.length ? "typing" : ""}>{subtitle}</small>
            </span>
          </button>
          {chat.timer > 0 && <span className="timer-chip" title="Disappearing messages"><Timer aria-hidden />{TIMERS.find(([s]) => s === chat.timer)?.[1]}</span>}
          {peer && chat.accepted && !chat.gone && !blocked && (
            <>
              <IconButton label="Voice call" onClick={() => onCall(false)}><Phone /></IconButton>
              <IconButton label="Video call" onClick={() => onCall(true)}><Video /></IconButton>
            </>
          )}
          <IconButton label="Chat details" aria-pressed={details} onClick={() => setDetails(!details)}><Info /></IconButton>
        </header>

        {pinned && (
          <div className="pinned">
            <button type="button" onClick={() => jump(pinned.id)}><Pin aria-hidden /><span><strong>Pinned</strong>{preview(pinned)}</span></button>
            <IconButton label="Unpin" onClick={() => run(() => engine.pin(chat.id, null))}><X /></IconButton>
          </div>
        )}
        {erasing && (
          <div className="erase-request" role="alert">
            <p><strong>{title} asked to erase this chat.</strong> If you agree, it's deleted from both your devices.</p>
            <Button busy={busy} onClick={() => run(() => engine.erase(chat.id, "no"))}>Keep it</Button>
            <Button tone="danger" busy={busy} onClick={() => run(() => engine.erase(chat.id, "yes"))}>Erase for both</Button>
          </div>
        )}

        <div className="messages" ref={scroller} onScroll={onScroll} style={{ backgroundImage: pattern }} tabIndex={0} role="log" aria-label={`Messages with ${title}`}>
          <div className="messages-inner">
            {visible.length === 0 && (
              <div className="first-note">
                <p><strong>Only {chat.type === "group" ? "the people in this group" : `you and ${title}`} can read what's sent here.</strong></p>
                <p>{peer ? "The pattern behind this chat is drawn from your shared security number. You both see the same one." : "Messages are encrypted separately for every person."}</p>
              </div>
            )}
            {visible.map((m, i) => {
              const before = visible[i - 1];
              const after = visible[i + 1];
              const newDay = !before || new Date(before.ts).toDateString() !== new Date(m.ts).toDateString();
              const joins = (a?: Message, b?: Message) => !!a && !!b && !a.notice && !b.notice && a.from === b.from && Math.abs(b.ts - a.ts) < 300_000;
              return (
                <div key={m.id} className="slot">
                  {newDay && <div className="day"><span>{day(m.ts)}</span></div>}
                  <Bubble chat={chat} m={m} first={newDay || !joins(before, m)} last={!joins(m, after)} focused={focus === m.id}
                    onMenu={(target, at) => setMenu({ m: target, at })} onJump={jump} onOpenImage={setImage} />
                </div>
              );
            })}
            {typing.length > 0 && <div className="line theirs first last"><div className="bubble typing-dots" aria-label="Typing"><i /><i /><i /></div></div>}
          </div>
        </div>
        {away && <IconButton label="Jump to newest" className="to-bottom" onClick={() => scroller.current!.scrollTo({ top: scroller.current!.scrollHeight, behavior: "smooth" })}><ArrowDown /></IconButton>}
        <div className="foot">{foot}</div>
        {dragging && chat.accepted && <div className="drop-hint">Drop to send. It's encrypted first.</div>}
      </main>

      {details && <Details chat={chat} onClose={() => setDetails(false)} onClosedChat={onBack} />}
      {menu && (
        <Menu
          at={menu.at} items={actions(menu.m)} onClose={() => setMenu(null)}
          top={!menu.m.deleted && !chat.gone && (
            <div className="quick-reactions">
              {QUICK.map((e) => (
                <button key={e} type="button" aria-label={`React with ${e}`} aria-pressed={menu.m.reactions[engine.me.userId] === e}
                  onClick={() => { setMenu(null); engine.react(menu.m, e).catch((err) => toast(explain(err))); }}>{e}</button>
              ))}
            </div>
          )}
        />
      )}
      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} />}
      {image && <Lightbox file={image} onClose={() => setImage(null)} />}
    </>
  );
}

function Lightbox({ file, onClose }: { file: FileRef; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { url } = useFileUrl(file);
  useEffect(() => {
    if (!ref.current!.open) ref.current!.showModal();
  }, []);
  return (
    <dialog ref={ref} className="lightbox" aria-label={file.name} onClose={onClose} onClick={() => ref.current!.close()}>
      {url && <img src={url} alt={file.name} />}
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        {url && <a className="button plain" href={url} download={file.name}>Save photo</a>}
        <IconButton label="Close photo" onClick={() => ref.current!.close()}><X /></IconButton>
      </div>
    </dialog>
  );
}
