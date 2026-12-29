import { BadgeCheck, Ban, Eraser, LogOut, Pencil, UserMinus, UserPlus, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { TIMERS } from "../lib/engine";
import { presenceText } from "../lib/format";
import type { Chat, Person } from "../lib/types";
import { Avatar, Button, Confirm, type Confirmation, Dialog, Field, IconButton, Switch, useAction, useEngine } from "./kit";
import { useChatPattern } from "./Conversation";

export function Details({ chat, onClose, onClosedChat }: { chat: Chat; onClose: () => void; onClosedChat: () => void }) {
  const engine = useEngine();
  const [busy, run] = useAction();
  const [ask, setAsk] = useState<Confirmation | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const peer = engine.peer(chat);
  const title = engine.title(chat);
  const admin = !!chat.members.find((m) => m.id === engine.me.userId)?.admin;
  const live = chat.accepted && !chat.gone;

  return (
    <aside className="details" aria-label="Chat details">
      <header>
        <h2>Details</h2>
        <IconButton label="Close details" onClick={onClose}><X /></IconButton>
      </header>
      <div className="details-scroll">
        <section className="identity">
          <Avatar name={title} id={peer?.id ?? chat.id} src={peer?.avatar} size={96} />
          <h3>
            {title}
            {chat.type === "group" && admin && live && <IconButton label="Rename group" onClick={() => setRenaming(true)}><Pencil /></IconButton>}
          </h3>
          {peer ? <p>@{peer.username}{presenceText(peer.presence) && ` · ${presenceText(peer.presence)}`}</p> : <p>{chat.members.length} people</p>}
          {peer?.about && <p className="about">{peer.about}</p>}
        </section>

        {peer && <Safety chat={chat} peer={peer} />}

        <section>
          <div className="row">
            <div className="row-text">
              <label htmlFor="timer">Disappearing messages</label>
              <p>New messages delete themselves this long after they're read.</p>
            </div>
            <select id="timer" value={chat.timer} disabled={!live || busy} onChange={(e) => void run(() => engine.setTimer(chat.id, Number(e.target.value)))}>
              {TIMERS.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
            </select>
          </div>
          <Switch label="Mute" hint="No notifications from this chat." checked={chat.muted} onChange={(muted) => void engine.updateChat(chat.id, { muted })} />
        </section>

        {chat.type === "group" && (
          <section>
            <h3 className="section-title">People</h3>
            <ul className="people">
              {chat.members.map((m) => {
                const person = engine.people.get(m.id);
                const me = m.id === engine.me.userId;
                return (
                  <li key={m.id}>
                    <Avatar name={me ? engine.me.name : engine.name(m.id)} id={m.id} src={me ? engine.me.avatar : person?.avatar} size={36} />
                    <span><strong>{engine.name(m.id)}</strong><small>{m.admin ? "Admin" : `@${me ? engine.me.username : person?.username}`}</small></span>
                    {admin && !me && live && (
                      <IconButton label={`Remove ${engine.name(m.id)}`} onClick={() => setAsk({
                        title: `Remove ${engine.name(m.id)}?`, body: "They'll stop getting new messages. They keep what they already have.",
                        action: "Remove", danger: true, run: () => engine.removeMember(chat.id, m.id),
                      })}><UserMinus /></IconButton>
                    )}
                  </li>
                );
              })}
            </ul>
            {admin && live && <Button onClick={() => setAdding(true)}><UserPlus /> Add someone</Button>}
          </section>
        )}

        <section className="danger-zone">
          {peer && live && (
            <button type="button" disabled={chat.eraseAskedBy === engine.me.userId} onClick={() => setAsk({
              title: "Ask to erase this chat?", body: `If ${title} agrees, every message is deleted from both your devices.`,
              action: "Send request", run: () => engine.erase(chat.id, "ask"),
            })}><Eraser /> {chat.eraseAskedBy === engine.me.userId ? `Waiting for ${title} to agree` : "Erase for both of us"}</button>
          )}
          <button type="button" onClick={() => setAsk({
            title: "Clear messages here?", body: "All messages in this chat are deleted from this device only.", action: "Clear messages", danger: true, run: () => engine.clear(chat.id),
          })}><Eraser /> Clear messages on this device</button>
          {peer && (engine.me.blocked.includes(peer.id) ? (
            <button type="button" onClick={() => void run(() => engine.setBlocked(peer.id, false))}><Ban /> Unblock {title}</button>
          ) : (
            <button type="button" className="danger" onClick={() => setAsk({
              title: `Block ${title}?`, body: "They can't message you or see when you're online. They aren't told.", action: "Block", danger: true, run: () => engine.setBlocked(peer.id, true),
            })}><Ban /> Block {title}</button>
          ))}
          {chat.type === "group" && live && (
            <button type="button" className="danger" onClick={() => setAsk({
              title: "Leave this group?", body: "You'll stop getting its messages, and its history will be deleted from this device.", action: "Leave group", danger: true,
              run: async () => { await engine.deleteChat(chat.id); onClosedChat(); },
            })}><LogOut /> Leave group</button>
          )}
        </section>
      </div>
      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} />}
      {adding && <AddPerson chat={chat} onClose={() => setAdding(false)} />}
      {renaming && <Rename chat={chat} onClose={() => setRenaming(false)} />}
    </aside>
  );
}

function Safety({ chat, peer }: { chat: Chat; peer: Person }) {
  const engine = useEngine();
  const pattern = useChatPattern(chat);
  const number = engine.safetyNumber(peer);
  return (
    <section className="safety">
      <h3 className="section-title">Security number</h3>
      <div className="safety-card" style={{ backgroundImage: pattern }}>
        {number ? <output>{number.match(/.{5}/g)!.map((g, i) => <span key={i}>{g}</span>)}</output> : <p>Loading…</p>}
      </div>
      <p>Compare these digits with {peer.name} in person or on a call. If they match, nobody is listening in.</p>
      {peer.verified ? (
        <div className="verified-row"><span><BadgeCheck /> You verified this</span><button type="button" className="link" onClick={() => void engine.setVerified(peer.id, false)}>Undo</button></div>
      ) : (
        <Button disabled={!number} onClick={() => void engine.setVerified(peer.id, true)}><BadgeCheck /> They match</Button>
      )}
    </section>
  );
}

function AddPerson({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const engine = useEngine();
  const [busy, run] = useAction();
  const [username, setUsername] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(async () => engine.addMember(chat.id, (await engine.lookup(username.trim())).id))) onClose();
  };
  return (
    <Dialog title="Add someone" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Username" autoFocus autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} hint="They'll see new messages only, not earlier ones." />
        <footer><Button onClick={onClose}>Cancel</Button><Button type="submit" tone="primary" busy={busy} disabled={!username.trim()}>Add to group</Button></footer>
      </form>
    </Dialog>
  );
}

function Rename({ chat, onClose }: { chat: Chat; onClose: () => void }) {
  const engine = useEngine();
  const [busy, run] = useAction();
  const [title, setTitle] = useState(chat.title);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => engine.setTitle(chat.id, title.trim()))) onClose();
  };
  return (
    <Dialog title="Rename group" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Group name" autoFocus maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} hint="Encrypted. The server never sees it." />
        <footer><Button onClick={onClose}>Cancel</Button><Button type="submit" tone="primary" busy={busy} disabled={!title.trim()}>Save</Button></footer>
      </form>
    </Dialog>
  );
}
