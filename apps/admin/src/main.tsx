import "@fontsource-variable/onest";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

type Overview = Record<"users" | "suspended" | "devices" | "chats" | "waiting" | "files" | "fileBytes" | "appeals", number>;
type User = { id: string; username: string; name: string; suspended: string | null; created: number; lastSeen: number; devices: number };
type Appeal = { id: string; username: string; name: string; reason: string; suspended: string | null; status: "open" | "approved" | "declined"; created: number };
type Ask = { title: string; body: string; action: string; reason?: boolean; run: (reason: string) => Promise<unknown> };

const TOKEN = "eli-admin";
const date = (ts: number) => new Date(ts).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = sessionStorage.getItem(TOKEN);
  const res = await fetch(`/api/admin${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => {
    throw new Error("Can't reach the server. Check that it's running.");
  });
  if (res.ok) return (await res.json()) as T;
  if (res.status === 401 && token) {
    sessionStorage.removeItem(TOKEN);
    location.reload();
  }
  if (res.status === 401) throw new Error("That username and password don't match.");
  if (res.status === 429) throw new Error("Too many attempts. Wait 15 minutes and try again.");
  throw new Error("That didn't work. Refresh and try again.");
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    try {
      const { token } = await call<{ token: string }>("POST", "/login", { username: form.get("username"), password: form.get("password") });
      sessionStorage.setItem(TOKEN, token);
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <main className="sign-in">
      <form onSubmit={submit}>
        <h1>EliSecureChat admin</h1>
        <label>Username<input name="username" autoComplete="username" required autoFocus /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
      </form>
    </main>
  );
}

function Confirm({ ask, onClose, onDone }: { ask: Ask; onClose: () => void; onDone: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!ref.current!.open) ref.current!.showModal();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await ask.run(reason.trim());
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="ask-title">
      <form onSubmit={submit}>
        <h2 id="ask-title">{ask.title}</h2>
        <p>{ask.body}</p>
        {ask.reason && <label>Reason, shown to the person<input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required autoFocus /></label>}
        {error && <p className="error" role="alert">{error}</p>}
        <footer>
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="danger">{ask.action}</button>
        </footer>
      </form>
    </dialog>
  );
}

function Console() {
  const [data, setData] = useState<{ overview: Overview; users: User[]; appeals: Appeal[] } | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);

  const load = useCallback(async () => {
    try {
      const [overview, users, appeals] = await Promise.all([call<Overview>("GET", "/overview"), call<User[]>("GET", "/users"), call<Appeal[]>("GET", "/appeals")]);
      setData({ overview, users, appeals });
      setError("");
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const act = (work: Promise<unknown>) => void work.then(load, (err: Error) => setError(err.message));
  if (!data) return <main className="sign-in"><p role="status">{error || "Loading…"}</p></main>;

  const { overview: o } = data;
  const needle = query.trim().toLowerCase();
  const users = data.users.filter((u) => `${u.name} ${u.username}`.toLowerCase().includes(needle));
  const open = data.appeals.filter((a) => a.status === "open");

  return (
    <main className="console">
      <header>
        <h1>EliSecureChat admin</h1>
        <button onClick={() => void load()}>Refresh</button>
        <button onClick={() => void call("POST", "/logout").finally(() => { sessionStorage.removeItem(TOKEN); location.reload(); })}>Sign out</button>
      </header>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="summary">
        <strong>{o.users}</strong> accounts ({o.suspended} suspended) on <strong>{o.devices}</strong> devices, in <strong>{o.chats}</strong> chats.{" "}
        <strong>{o.waiting}</strong> encrypted messages are waiting for delivery and <strong>{o.files}</strong> encrypted files use{" "}
        <strong>{(o.fileBytes / 1024 ** 2).toFixed(1)} MB</strong>. Message contents can't be shown here because this server can't read them.
      </p>

      {open.length > 0 && (
        <section>
          <h2>Review requests</h2>
          <ul className="appeals">
            {open.map((a) => (
              <li key={a.id}>
                <div>
                  <strong>{a.name}</strong> @{a.username}, {date(a.created)}
                  <p>{a.reason}</p>
                  <small>Suspended for: {a.suspended ?? "no longer suspended"}</small>
                </div>
                <button onClick={() => act(call("POST", `/appeals/${a.id}/decline`))}>Decline</button>
                <button className="primary" onClick={() => act(call("POST", `/appeals/${a.id}/approve`))}>Restore account</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <div className="section-head">
          <h2>People</h2>
          <input type="search" placeholder="Filter by name or username" aria-label="Filter people" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="table">
          <table>
            <thead><tr><th>Name</th><th>Joined</th><th>Last seen</th><th>Devices</th><th>Status</th><th><span className="hidden">Actions</span></th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td><strong>{u.name}</strong><small>@{u.username}</small></td>
                  <td>{date(u.created)}</td>
                  <td>{date(u.lastSeen)}</td>
                  <td>{u.devices}</td>
                  <td>{u.suspended ? <span className="suspended" title={u.suspended}>Suspended</span> : "Active"}</td>
                  <td className="actions">
                    {u.suspended ? (
                      <button onClick={() => act(call("POST", `/users/${u.id}/restore`))}>Restore</button>
                    ) : (
                      <button onClick={() => setAsk({ title: `Suspend ${u.name}?`, body: "They're signed out everywhere and can't sign in until you restore them. They can ask for a review.", action: "Suspend", reason: true, run: (reason) => call("POST", `/users/${u.id}/suspend`, { reason }) })}>Suspend</button>
                    )}
                    <button className="danger" onClick={() => setAsk({ title: `Delete ${u.name}?`, body: "Their profile, devices, files and undelivered messages are deleted now. This can't be undone.", action: "Delete account", run: () => call("DELETE", `/users/${u.id}`) })}>Delete</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {users.length === 0 && <p className="none">{needle ? "No one matches that." : "No accounts yet."}</p>}
        </div>
      </section>
      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} onDone={() => { setAsk(null); void load(); }} />}
    </main>
  );
}

function App() {
  const [signedIn, setSignedIn] = useState(() => !!sessionStorage.getItem(TOKEN));
  return signedIn ? <Console /> : <SignIn onDone={() => setSignedIn(true)} />;
}

createRoot(document.getElementById("root")!).render(<App />);
