import { Archive, ArchiveRestore, BellOff, Bell, Pin, PinOff, Search, SquarePen, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Calls } from "../lib/calls";
import { listTime, preview } from "../lib/format";
import type { Chat, Message } from "../lib/types";
import { Notice } from "./App";
import { CallScreen } from "./CallScreen";
import { Conversation } from "./Conversation";
import { type Anchor, Avatar, Button, Confirm, type Confirmation, IconButton, Mark, Menu, type MenuItem, useEngine } from "./kit";
import { NewChat } from "./NewChat";
import { Settings } from "./Settings";
import { Receipt } from "./Bubble";

export function Shell({ calls }: { calls: Calls }) {
  const engine = useEngine();
  const call = useSyncExternalStore(calls.subscribe, calls.snapshot);
  const [openId, setOpenId] = useState<string | null>(null);
  const [focusMessage, setFocusMessage] = useState<string | null>(null);
  const [panel, setPanel] = useState<"chats" | "settings">("chats");
  const [composing, setComposing] = useState(false);
  const { settings } = engine.me;

  const open = (id: string | null, messageId: string | null = null) => {
    engine.openChatId = id;
    setOpenId(id);
    setFocusMessage(messageId);
    if (id) void engine.markRead(id);
  };

  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "system") root.removeAttribute("data-theme");
    else root.dataset.theme = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    engine.onMessage = (chat) => {
      if (chat.muted || !chat.accepted || !engine.me.settings.notifications || document.visibilityState === "visible") return;
      if (Notification.permission !== "granted") return;
      // Names only. Message text never goes to the system's notification history.
      const n = new Notification(engine.title(chat), { body: "New message", tag: chat.id, icon: "/icon.svg" });
      n.onclick = () => {
        window.focus();
        open(chat.id);
      };
    };
    const seen = () => {
      if (document.visibilityState === "visible" && engine.openChatId) void engine.markRead(engine.openChatId);
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [engine]);

  // Locking reloads the page, which clears every key and message from memory.
  useEffect(() => {
    if (!engine.vault.hasPasscode || !settings.autoLock) return;
    let timer = 0;
    const watch = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") timer = window.setTimeout(() => location.reload(), settings.autoLock * 60_000);
    };
    document.addEventListener("visibilitychange", watch);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", watch);
    };
  }, [engine.vault.hasPasscode, settings.autoLock]);

  const total = [...engine.chats.values()].filter((c) => !c.muted && !c.hidden).reduce((n, c) => n + engine.unread(c.id), 0);
  useEffect(() => {
    document.title = total ? `(${total}) EliSecureChat` : "EliSecureChat";
  }, [total]);

  if (engine.signedOut) {
    return (
      <Notice
        title="This device was signed out"
        action={<Button tone="danger" onClick={async () => { await engine.vault.wipe(); location.reload(); }}>Erase and sign in again</Button>}
      >
        It was removed from your account, or the account was suspended or deleted. Signing in again erases the messages stored here.
      </Notice>
    );
  }

  const chat = openId ? engine.chats.get(openId) : undefined;
  return (
    <div className="shell" data-open={!!chat}>
      <aside className="sidebar">
        {panel === "settings" ? (
          <Settings onBack={() => setPanel("chats")} />
        ) : (
          <ChatList openId={openId} onOpen={open} onCompose={() => setComposing(true)} onSettings={() => setPanel("settings")} />
        )}
      </aside>
      {chat && !chat.hidden ? (
        <Conversation key={chat.id} chat={chat} focusMessage={focusMessage} onBack={() => open(null)} onCall={(video) => {
          const peer = engine.peer(chat);
          if (peer) void calls.start(chat.id, peer.id, video);
        }} />
      ) : (
        <main className="nothing-open">
          <Mark size={72} />
          <p>Pick a chat, or start a new one.</p>
          <Button onClick={() => setComposing(true)}><SquarePen /> New chat</Button>
        </main>
      )}
      {composing && <NewChat onClose={() => setComposing(false)} onOpen={(id) => { setComposing(false); setPanel("chats"); open(id); }} />}
      {call && <CallScreen calls={calls} call={call} />}
      {settings.curtain && <Curtain />}
    </div>
  );
}

function Curtain() {
  const [away, setAway] = useState(false);
  useEffect(() => {
    const hide = () => setAway(true);
    const show = () => setAway(false);
    window.addEventListener("blur", hide);
    window.addEventListener("focus", show);
    return () => {
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", show);
    };
  }, []);
  return away ? <div className="curtain"><Mark size={96} /></div> : null;
}

function ChatList({ openId, onOpen, onCompose, onSettings }: {
  openId: string | null;
  onOpen: (id: string, messageId?: string) => void;
  onCompose: () => void;
  onSettings: () => void;
}) {
  const engine = useEngine();
  const [query, setQuery] = useState("");
  const [archive, setArchive] = useState(false);
  const [menu, setMenu] = useState<{ at: Anchor; chat: Chat } | null>(null);
  const [ask, setAsk] = useState<Confirmation | null>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const last = (chat: Chat) => engine.messages.get(chat.id)?.at(-1);
  const all = [...engine.chats.values()]
    .filter((c) => !c.hidden && (c.accepted || c.type === "group" || last(c)))
    .sort((a, b) => Number(b.onTop) - Number(a.onTop) || (last(b)?.ts ?? b.created) - (last(a)?.ts ?? a.created));
  const requests = all.filter((c) => !c.accepted && !c.gone);
  const main = all.filter((c) => (c.accepted || c.gone) && c.archived === archive);
  const archived = all.filter((c) => c.archived && c.accepted).length;

  const needle = query.trim().toLowerCase();
  const found = useMemo(() => {
    if (!needle) return null;
    const hits: Message[] = [];
    if (needle.length > 1) {
      for (const list of engine.messages.values()) {
        for (const m of list) if (!m.notice && `${m.text} ${m.file?.name ?? ""}`.toLowerCase().includes(needle)) hits.push(m);
      }
    }
    return hits.sort((a, b) => b.ts - a.ts).slice(0, 50);
  }, [needle, engine.version]);
  const matching = needle ? all.filter((c) => `${engine.title(c)} ${engine.peer(c)?.username ?? ""}`.toLowerCase().includes(needle)) : [];

  const actions = (chat: Chat): MenuItem[] => [
    { label: chat.onTop ? "Unpin from top" : "Pin to top", icon: chat.onTop ? <PinOff /> : <Pin />, run: () => void engine.updateChat(chat.id, { onTop: !chat.onTop }) },
    { label: chat.muted ? "Unmute" : "Mute", icon: chat.muted ? <Bell /> : <BellOff />, run: () => void engine.updateChat(chat.id, { muted: !chat.muted }) },
    { label: chat.archived ? "Move to chats" : "Archive", icon: chat.archived ? <ArchiveRestore /> : <Archive />, run: () => void engine.updateChat(chat.id, { archived: !chat.archived }) },
    {
      label: chat.type === "group" && !chat.gone ? "Leave and delete" : "Delete from this device",
      icon: <Trash2 />, danger: true,
      run: () => setAsk({
        title: chat.type === "group" && !chat.gone ? "Leave this group?" : "Delete this chat?",
        body: chat.type === "group" && !chat.gone
          ? "You'll stop getting its messages, and its history will be deleted from this device."
          : "Its messages will be deleted from this device. The other person keeps their copy.",
        action: chat.type === "group" && !chat.gone ? "Leave group" : "Delete chat", danger: true, run: () => engine.deleteChat(chat.id),
      }),
    },
  ];

  const row = (chat: Chat) => (
    <ChatRow key={chat.id} chat={chat} active={chat.id === openId} onOpen={() => onOpen(chat.id)} onMenu={(at) => setMenu({ at, chat })} />
  );

  return (
    <>
      <header className="sidebar-top">
        <button type="button" className="me" onClick={onSettings} aria-label="Settings and profile" title="Settings and profile">
          <Avatar name={engine.me.name} id={engine.me.userId} src={engine.me.avatar} size={38} />
        </button>
        <div className="search">
          <Search aria-hidden />
          <input ref={search} type="search" placeholder="Search" aria-label="Search chats and messages" value={query}
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} />
          {query && <IconButton label="Clear search" onClick={() => setQuery("")}><X /></IconButton>}
        </div>
        <IconButton label="New chat" onClick={onCompose}><SquarePen /></IconButton>
      </header>
      {engine.connection !== "online" && (
        <p className="connection" role="status">{engine.connection === "connecting" ? "Connecting…" : "Offline. Messages will send when you're back."}</p>
      )}
      <nav className="chat-list" aria-label="Chats">
        {found ? (
          <>
            {matching.length > 0 && <h2>Chats</h2>}
            {matching.map(row)}
            {found.length > 0 && <h2>Messages</h2>}
            {found.map((m) => (
              <button type="button" className="chat-row hit" key={m.id} onClick={() => onOpen(m.chatId, m.id)}>
                <span className="chat-row-text">
                  <span className="chat-row-top"><strong>{engine.title(engine.chats.get(m.chatId)!)}</strong><time>{listTime(m.ts)}</time></span>
                  <span className="chat-row-bottom"><span className="preview">{engine.name(m.from)}: {excerpt(preview(m), needle)}</span></span>
                </span>
              </button>
            ))}
            {matching.length + found.length === 0 && <p className="list-note">Nothing on this device matches “{query}”.</p>}
          </>
        ) : (
          <>
            {!archive && requests.length > 0 && <><h2>Message requests</h2>{requests.map(row)}<h2>Chats</h2></>}
            {archive && <button type="button" className="archive-toggle" onClick={() => setArchive(false)}><ArchiveRestore /> Back to chats</button>}
            {main.map(row)}
            {!archive && archived > 0 && <button type="button" className="archive-toggle" onClick={() => setArchive(true)}><Archive /> Archived ({archived})</button>}
            {main.length + requests.length === 0 && !archive && (
              <div className="list-empty">
                <p>No chats yet. Ask a friend for their username, or give them yours:</p>
                <button type="button" className="handle" title="Copy username" onClick={() => void navigator.clipboard.writeText(engine.me.username)}>@{engine.me.username}</button>
                <Button tone="primary" onClick={onCompose}>Start a chat</Button>
              </div>
            )}
          </>
        )}
      </nav>
      {menu && <Menu at={menu.at} items={actions(menu.chat)} onClose={() => setMenu(null)} />}
      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} />}
    </>
  );
}

function excerpt(text: string, needle: string) {
  const at = text.toLowerCase().indexOf(needle);
  return at > 28 ? `…${text.slice(at - 18)}` : text;
}

function ChatRow({ chat, active, onOpen, onMenu }: { chat: Chat; active: boolean; onOpen: () => void; onMenu: (at: Anchor) => void }) {
  const engine = useEngine();
  const m = engine.messages.get(chat.id)?.at(-1);
  const peer = engine.peer(chat);
  const unread = engine.unread(chat.id);
  const typing = [...(engine.typing.get(chat.id)?.keys() ?? [])];
  const mine = m?.from === engine.me.userId;
  const title = engine.title(chat);
  return (
    <button
      type="button" className="chat-row" aria-current={active} onClick={onOpen}
      onContextMenu={(e) => { e.preventDefault(); onMenu({ x: e.clientX, y: e.clientY }); }}
    >
      <Avatar name={title} id={peer?.id ?? chat.id} src={peer?.avatar} size={48} online={peer?.presence?.online} />
      <span className="chat-row-text">
        <span className="chat-row-top">
          <strong>{title}</strong>
          {chat.muted && <BellOff aria-label="Muted" />}
          {m && <time>{listTime(m.ts)}</time>}
        </span>
        <span className="chat-row-bottom">
          {mine && !m.notice && !m.deleted && !typing.length && <Receipt chat={chat} message={m} />}
          <span className={`preview ${typing.length ? "typing" : ""}`}>
            {typing.length ? "Typing…" : chat.draft && !active ? <><em>Draft:</em> {chat.draft}</>
              : m ? `${chat.type === "group" && !mine && m.from ? `${engine.name(m.from).split(" ")[0]}: ` : ""}${preview(m)}` : "Say hello"}
          </span>
          {unread > 0 ? <b className={`badge ${chat.muted ? "quiet" : ""}`} aria-label={`${unread} unread`}>{unread}</b> : chat.onTop && <Pin className="top-pin" aria-label="Pinned" />}
        </span>
      </span>
    </button>
  );
}
