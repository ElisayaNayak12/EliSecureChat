import { ArrowLeft, Camera, Laptop, Lock, LogOut, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { listTime } from "../lib/format";
import { makeAvatar } from "../lib/media";
import type { Settings as Prefs } from "../lib/types";
import { Avatar, Button, Confirm, type Confirmation, Dialog, Field, IconButton, Switch, useAction, useEngine, useToast } from "./kit";

type Device = { id: string; label: string; lastSeen: number; current: boolean };

export function Settings({ onBack }: { onBack: () => void }) {
  const engine = useEngine();
  const toast = useToast();
  const [busy, run] = useAction();
  const { me } = engine;
  const [name, setName] = useState(me.name);
  const [about, setAbout] = useState(me.about);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [ask, setAsk] = useState<Confirmation | null>(null);
  const [dialog, setDialog] = useState<"passcode" | "password" | "delete" | null>(null);
  const photo = useRef<HTMLInputElement>(null);
  const set = (change: Partial<Prefs>) => void engine.updateSettings(change);

  const loadDevices = () => engine.devices().then(setDevices, () => setDevices([]));
  useEffect(() => void loadDevices(), [engine]);

  const notifications = async (on: boolean) => {
    if (on && (await Notification.requestPermission()) !== "granted") {
      toast("Your browser is blocking notifications. Allow them in its site settings.");
      return;
    }
    set({ notifications: on });
  };

  return (
    <div className="settings">
      <header className="sidebar-top">
        <IconButton label="Back to chats" onClick={onBack}><ArrowLeft /></IconButton>
        <h2>Settings</h2>
      </header>
      <div className="settings-scroll">
        <section className="profile">
          <button type="button" className="photo" onClick={() => photo.current!.click()} aria-label="Change photo">
            <Avatar name={me.name} id={me.userId} src={me.avatar} size={84} />
            <Camera aria-hidden />
          </button>
          <input ref={photo} type="file" accept="image/*" hidden onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void run(async () => engine.updateProfile({ avatar: await makeAvatar(file) }));
          }} />
          <button type="button" className="handle" onClick={() => navigator.clipboard.writeText(me.username).then(() => toast("Username copied"))} title="Copy username">@{me.username}</button>
          {me.avatar && <button type="button" className="link" onClick={() => void run(() => engine.updateProfile({ avatar: "" }))}>Remove photo</button>}
          <form onSubmit={(e) => { e.preventDefault(); void run(() => engine.updateProfile({ name: name.trim(), about: about.trim() })); }}>
            <Field label="Name" value={name} maxLength={48} required onChange={(e) => setName(e.target.value)} />
            <Field label="About" value={about} maxLength={140} onChange={(e) => setAbout(e.target.value)} hint="The server can see your name, photo and this line." />
            {(name.trim() !== me.name || about.trim() !== me.about) && <Button type="submit" tone="primary" busy={busy} disabled={!name.trim()}>Save profile</Button>}
          </form>
        </section>

        <section>
          <h3 className="section-title">Privacy</h3>
          <Switch label="Read receipts" hint="Let people see when you've read their messages." checked={me.settings.readReceipts} onChange={(readReceipts) => set({ readReceipts })} />
          <Switch label="Typing indicator" hint="Let people see when you're typing." checked={me.settings.typing} onChange={(typing) => set({ typing })} />
          <Switch label="Online and last seen" hint="Only people you chat with can ever see this." checked={me.showLastSeen} disabled={busy} onChange={(showLastSeen) => void run(() => engine.updateProfile({ showLastSeen }))} />
        </section>

        <section>
          <h3 className="section-title">This device</h3>
          <div className="row">
            <div className="row-text"><span>Passcode</span><p>{engine.vault.hasPasscode ? "On. Everything stored here is locked with it." : "Lock the messages and keys stored here."}</p></div>
            <Button onClick={() => setDialog("passcode")}>{engine.vault.hasPasscode ? "Change" : "Set up"}</Button>
          </div>
          {engine.vault.hasPasscode && (
            <div className="row">
              <div className="row-text"><label htmlFor="autolock">Lock when in the background</label></div>
              <select id="autolock" value={me.settings.autoLock} onChange={(e) => set({ autoLock: Number(e.target.value) })}>
                <option value={1}>After 1 minute</option><option value={5}>After 5 minutes</option><option value={60}>After 1 hour</option><option value={0}>Never</option>
              </select>
            </div>
          )}
          {engine.vault.hasPasscode && <Button onClick={() => location.reload()}><Lock /> Lock now</Button>}
          <Switch label="Cover when I switch away" hint="Hides the window's contents when another window is in front." checked={me.settings.curtain} onChange={(curtain) => set({ curtain })} />
          <Switch label="Notifications" hint="Shows who wrote, never what they wrote." checked={me.settings.notifications} onChange={(on) => void notifications(on)} />
          <div className="row">
            <div className="row-text"><label htmlFor="theme">Theme</label></div>
            <select id="theme" value={me.settings.theme} onChange={(e) => set({ theme: e.target.value as Prefs["theme"] })}>
              <option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </div>
        </section>

        <section>
          <h3 className="section-title">Your devices</h3>
          <ul className="people">
            {devices?.map((d) => (
              <li key={d.id}>
                <Laptop aria-hidden />
                <span><strong>{d.label}</strong><small>{d.current ? "This device" : `Last active ${listTime(d.lastSeen)}`}</small></span>
                {!d.current && <Button onClick={() => setAsk({
                  title: `Remove ${d.label}?`, body: "It's signed out straight away and gets no new messages.", action: "Remove device", danger: true,
                  run: async () => { await engine.removeDevice(d.id); await loadDevices(); },
                })}>Remove</Button>}
              </li>
            ))}
          </ul>
          <p className="field-hint">To add a device, sign in there and enter your recovery key.</p>
        </section>

        <section className="danger-zone">
          <h3 className="section-title">Account</h3>
          <button type="button" onClick={() => setDialog("password")}><Lock /> Change password</button>
          <button type="button" className="danger" onClick={() => setAsk({
            title: "Sign out of this device?", body: "Messages stored here are erased. You'll need your password and recovery key to sign in again.",
            action: "Sign out and erase", danger: true, run: async () => { await engine.signOut(); location.reload(); },
          })}><LogOut /> Sign out</button>
          <button type="button" className="danger" onClick={() => setDialog("delete")}><Trash2 /> Delete account</button>
        </section>
      </div>
      {ask && <Confirm ask={ask} onClose={() => setAsk(null)} />}
      {dialog === "passcode" && <Passcode onClose={() => setDialog(null)} />}
      {dialog === "password" && <ChangePassword onClose={() => setDialog(null)} />}
      {dialog === "delete" && <DeleteAccount onClose={() => setDialog(null)} />}
    </div>
  );
}

function Passcode({ onClose }: { onClose: () => void }) {
  const { vault } = useEngine();
  const engine = useEngine();
  const toast = useToast();
  const [busy, run] = useAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const save = (value: string | null) => run(async () => {
    if (vault.hasPasscode && !(await vault.unlock(current))) throw new Error("Your current passcode isn't right.");
    await vault.setPasscode(value);
    await engine.updateSettings({});
    toast(value ? "Passcode set" : "Passcode removed");
    onClose();
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(next);
  };
  return (
    <Dialog title={vault.hasPasscode ? "Change passcode" : "Set a passcode"} onClose={onClose}>
      <form onSubmit={submit}>
        <p className="dialog-text">You'll type this each time you open the app here. If you forget it, the messages on this device can't be recovered.</p>
        {vault.hasPasscode && <Field label="Current passcode" type="password" autoComplete="off" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />}
        <Field label="New passcode" type="password" autoComplete="off" hint="At least 6 characters. Longer is stronger." value={next} onChange={(e) => setNext(e.target.value)} />
        <Field label="Repeat it" type="password" autoComplete="off" value={again} onChange={(e) => setAgain(e.target.value)} error={again && again !== next ? "These don't match yet." : undefined} />
        <footer>
          {vault.hasPasscode && <Button busy={busy} disabled={!current} onClick={() => void save(null)}>Turn off</Button>}
          <Button type="submit" tone="primary" busy={busy} disabled={next.length < 6 || next !== again}>Save passcode</Button>
        </footer>
      </form>
    </Dialog>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const engine = useEngine();
  const toast = useToast();
  const [busy, run] = useAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => engine.changePassword(current, next))) {
      toast("Password changed");
      onClose();
    }
  };
  return (
    <Dialog title="Change password" onClose={onClose}>
      <form onSubmit={submit}>
        <Field label="Current password" type="password" autoComplete="current-password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field label="New password" type="password" autoComplete="new-password" hint="At least 10 characters." value={next} onChange={(e) => setNext(e.target.value)} />
        <footer><Button onClick={onClose}>Cancel</Button><Button type="submit" tone="primary" busy={busy} disabled={!current || next.length < 10}>Change password</Button></footer>
      </form>
    </Dialog>
  );
}

function DeleteAccount({ onClose }: { onClose: () => void }) {
  const engine = useEngine();
  const [busy, run] = useAction();
  const [password, setPassword] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => engine.deleteAccount(password))) location.reload();
  };
  return (
    <Dialog title="Delete your account?" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="dialog-text">Your profile, devices, files and undelivered messages are deleted from the server now, and this device is erased. This can't be undone. People you wrote to keep the messages they received.</p>
        <Field label="Password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
        <footer><Button onClick={onClose}>Cancel</Button><Button type="submit" tone="danger" busy={busy} disabled={!password}>Delete account</Button></footer>
      </form>
    </Dialog>
  );
}
