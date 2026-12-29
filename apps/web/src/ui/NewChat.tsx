import { X } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { Card } from "../lib/types";
import { Avatar, Button, Dialog, Field, IconButton, useAction, useEngine } from "./kit";

export function NewChat({ onClose, onOpen }: { onClose: () => void; onOpen: (chatId: string) => void }) {
  const engine = useEngine();
  const [busy, run] = useAction();
  const [mode, setMode] = useState<"direct" | "group">("direct");
  const [username, setUsername] = useState("");
  const [title, setTitle] = useState("");
  const [people, setPeople] = useState<Card[]>([]);

  const add = (card: Card) => setPeople((list) => (list.some((p) => p.id === card.id) || card.id === engine.me.userId ? list : [...list, card]));
  const find = (e: FormEvent) => {
    e.preventDefault();
    if (!username.trim()) return;
    void run(async () => {
      const card = await engine.lookup(username.trim());
      if (card.id === engine.me.userId) throw new Error("That's your own username.");
      if (mode === "direct") onOpen(await engine.startDirect(card.id));
      else {
        add(card);
        setUsername("");
      }
    });
  };
  const known = [...engine.chats.values()].filter((c) => c.type === "direct" && c.accepted && !c.gone).flatMap((c) => engine.peer(c) ?? []);
  const suggestions = known.filter((p) => !people.some((x) => x.id === p.id));

  return (
    <Dialog title={mode === "direct" ? "New chat" : "New group"} onClose={onClose}>
      <div className="segments" role="group" aria-label="Chat type">
        <button type="button" aria-pressed={mode === "direct"} onClick={() => setMode("direct")}>One person</button>
        <button type="button" aria-pressed={mode === "group"} onClick={() => setMode("group")}>Group</button>
      </div>
      {mode === "group" && <Field label="Group name" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} hint="Encrypted. The server never sees it." />}
      <form onSubmit={find} className="find">
        <Field label="Username" autoFocus autoCapitalize="none" autoComplete="off" spellCheck={false} placeholder="for example, asha_k" value={username} onChange={(e) => setUsername(e.target.value)} />
        <Button type="submit" tone={mode === "direct" ? "primary" : "plain"} busy={busy} disabled={!username.trim()}>{mode === "direct" ? "Open chat" : "Add"}</Button>
      </form>
      {mode === "group" && people.length > 0 && (
        <ul className="chips">
          {people.map((p) => <li key={p.id}><Avatar name={p.name} id={p.id} src={p.avatar} size={24} />{p.name}<IconButton label={`Remove ${p.name}`} onClick={() => setPeople(people.filter((x) => x.id !== p.id))}><X /></IconButton></li>)}
        </ul>
      )}
      {mode === "group" && suggestions.length > 0 && (
        <ul className="people pick">
          {suggestions.map((p) => (
            <li key={p.id}><button type="button" onClick={() => add(p)}><Avatar name={p.name} id={p.id} src={p.avatar} size={36} /><span><strong>{p.name}</strong><small>@{p.username}</small></span></button></li>
          ))}
        </ul>
      )}
      {mode === "group" && (
        <footer>
          <Button onClick={onClose}>Cancel</Button>
          <Button tone="primary" busy={busy} disabled={!title.trim() || people.length === 0} onClick={() => void run(async () => onOpen(await engine.startGroup(title.trim(), people.map((p) => p.id))))}>Create group</Button>
        </footer>
      )}
    </Dialog>
  );
}
