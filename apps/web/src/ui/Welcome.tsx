import { newRecoveryKey } from "@secure-chat/crypto";
import { ArrowLeft, Copy, Download } from "lucide-react";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import * as account from "../lib/account";
import { ApiError, explain } from "../lib/api";
import { envelopePattern, seedFrom } from "../lib/pattern";
import type { Vault } from "../lib/vault";
import { Button, Field, IconButton, Mark, useToast } from "./kit";

type Step = "start" | "create" | "save-key" | "sign-in" | "approve" | "new-key" | "forgot" | "suspended";

export function Welcome({ vault, onReady }: { vault: Vault; onReady: () => Promise<void> }) {
  const toast = useToast();
  const [step, setStep] = useState<Step>("start");
  const [form, setForm] = useState({ name: "", username: "", password: "", recovery: "", reason: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<account.PendingLogin | null>(null);
  const [suspension, setSuspension] = useState("");
  const freshKey = useMemo(newRecoveryKey, []);
  const [ending, setEnding] = useState("");
  const pattern = useMemo(() => envelopePattern(seedFrom(freshKey), "rgba(190,205,245,.26)"), [freshKey]);

  const go = (next: Step) => {
    setError("");
    setEnding("");
    setStep(next);
  };
  const bind = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }),
  });
  const attempt = (work: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (err) {
      if (err instanceof ApiError && err.code === "SUSPENDED") {
        setSuspension(err.reason ?? "");
        setStep("suspended");
      } else {
        if (err instanceof ApiError && err.code === "USERNAME_TAKEN") setStep("create");
        setError(explain(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const checkDetails = attempt(async () => {
    if (!/^[a-z][a-z0-9_]{2,23}$/.test(form.username.trim().toLowerCase())) {
      throw new Error("Usernames are 3 to 24 letters, numbers or underscores, starting with a letter.");
    }
    if (form.password.length < 10) throw new Error("Use a password with at least 10 characters.");
    go("save-key");
  });
  const create = attempt(async () => {
    await account.register(vault, { ...form, name: form.name.trim(), recoveryKey: freshKey });
    await onReady();
  });
  const signIn = attempt(async () => {
    setPending(await account.login(form.username, form.password));
    go("approve");
  });
  const approve = attempt(async () => {
    await account.approveDevice(vault, pending!, form.recovery);
    await onReady();
  });
  const startOver = attempt(async () => {
    await account.resetIdentity(vault, pending!, freshKey);
    await onReady();
  });
  const recover = attempt(async () => {
    if (form.password.length < 10) throw new Error("Use a password with at least 10 characters.");
    await account.recoverPassword(form.username, form.recovery, form.password);
    toast("Password changed. Sign in with the new one.");
    go("sign-in");
  });
  const sendAppeal = attempt(async () => {
    await account.appeal(form.username, form.password, form.reason);
    toast("Request sent. An admin will review it.");
    go("start");
  });

  const Failure = error && <p className="form-error" role="alert">{error}</p>;
  const lastGroup = freshKey.slice(-4);

  const keyStep = (submit: (e: FormEvent) => void, action: string) => (
    <form onSubmit={submit}>
      <p>
        This key is the only way to add another device or replace a forgotten password. We can't see it and can't resend it. Write it
        down or put it in a password manager.
      </p>
      <output className="recovery-key">{freshKey.split("-").map((g, i) => <span key={i}>{g}</span>)}</output>
      <div className="button-pair">
        <Button onClick={() => navigator.clipboard.writeText(freshKey).then(() => toast("Recovery key copied"))}><Copy /> Copy</Button>
        <Button onClick={() => downloadKey(form.username, freshKey)}><Download /> Download</Button>
      </div>
      <Field
        label="Type the last 4 characters to confirm you saved it" value={ending} maxLength={4} autoComplete="off" autoCapitalize="characters"
        onChange={(e) => setEnding(e.target.value.toUpperCase())}
      />
      {Failure}
      <Button type="submit" tone="primary" busy={busy} disabled={ending !== lastGroup}>{busy ? "Creating your keys…" : action}</Button>
    </form>
  );

  const screens: Record<Step, { title: string; back?: Step; body: ReactNode }> = {
    start: {
      title: "Sealed before it leaves your hands.",
      body: (
        <>
          <p>Messages, files and calls that only you and the people you write to can open. No phone number needed.</p>
          <div className="stack">
            <Button tone="primary" onClick={() => go("create")}>Create an account</Button>
            <Button onClick={() => go("sign-in")}>Sign in</Button>
          </div>
        </>
      ),
    },
    create: {
      title: "Create your account",
      back: "start",
      body: (
        <form onSubmit={checkDetails}>
          <Field label="Your name" autoComplete="name" autoFocus required maxLength={48} {...bind("name")} />
          <Field label="Username" hint="People find you by typing this exactly. There's no public list." autoComplete="username" autoCapitalize="none" spellCheck={false} required {...bind("username")} />
          <Field label="Password" type="password" hint="At least 10 characters. A few random words work well." autoComplete="new-password" required {...bind("password")} />
          {Failure}
          <Button type="submit" tone="primary" busy={busy}>Continue</Button>
        </form>
      ),
    },
    "save-key": { title: "Save your recovery key", back: "create", body: keyStep(create, "Finish") },
    "sign-in": {
      title: "Sign in",
      back: "start",
      body: (
        <form onSubmit={signIn}>
          <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus required {...bind("username")} />
          <Field label="Password" type="password" autoComplete="current-password" required {...bind("password")} />
          {Failure}
          <Button type="submit" tone="primary" busy={busy}>{busy ? "Checking…" : "Continue"}</Button>
          <button type="button" className="link" onClick={() => go("forgot")}>Forgot your password?</button>
        </form>
      ),
    },
    approve: {
      title: "Approve this device",
      back: "sign-in",
      body: (
        <form onSubmit={approve}>
          <p>Enter your recovery key so your contacts can trust this device. It isn't stored here or sent to the server.</p>
          <Field label="Recovery key" autoComplete="off" autoCapitalize="characters" spellCheck={false} autoFocus required {...bind("recovery")} />
          <p className="field-hint">Older messages stay on your other devices. New ones arrive on both.</p>
          {Failure}
          <Button type="submit" tone="primary" busy={busy}>{busy ? "Approving…" : "Approve device"}</Button>
          <button type="button" className="link" onClick={() => go("new-key")}>I lost my recovery key</button>
        </form>
      ),
    },
    "new-key": {
      title: "Start with a new key",
      back: "approve",
      body: (
        <>
          <p className="callout">Your other devices will be signed out, and your contacts will be told that your security key changed.</p>
          {keyStep(startOver, "Replace my key")}
        </>
      ),
    },
    forgot: {
      title: "Set a new password",
      back: "sign-in",
      body: (
        <form onSubmit={recover}>
          <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required {...bind("username")} />
          <Field label="Recovery key" autoComplete="off" autoCapitalize="characters" spellCheck={false} required {...bind("recovery")} />
          <Field label="New password" type="password" autoComplete="new-password" hint="At least 10 characters." required {...bind("password")} />
          {Failure}
          <Button type="submit" tone="primary" busy={busy}>{busy ? "Changing…" : "Change password"}</Button>
        </form>
      ),
    },
    suspended: {
      title: "This account is suspended",
      back: "sign-in",
      body: (
        <form onSubmit={sendAppeal}>
          {suspension && <p className="callout">Reason: {suspension}</p>}
          <div className="field">
            <label htmlFor="reason">Ask for a review</label>
            <textarea id="reason" rows={4} minLength={10} maxLength={1000} required {...bind("reason")} />
            <p className="field-hint">Say what happened. An admin reads this and decides.</p>
          </div>
          {Failure}
          <Button type="submit" tone="primary" busy={busy}>Send request</Button>
        </form>
      ),
    },
  };
  const screen = screens[step];

  return (
    <main className="welcome">
      <div className="welcome-art" style={{ backgroundImage: pattern }} aria-hidden><Mark size={148} /></div>
      <section className="welcome-panel">
        <div className="welcome-brand"><Mark size={30} /> EliSecureChat</div>
        <div className="welcome-body">
          {screen.back && <IconButton label="Back" className="back" onClick={() => go(screen.back!)}><ArrowLeft /></IconButton>}
          <h1>{screen.title}</h1>
          {screen.body}
        </div>
      </section>
    </main>
  );
}

function downloadKey(username: string, key: string) {
  const text = `EliSecureChat recovery key\n\nUsername: ${username}\nKey: ${key}\n\nKeep this private. Anyone with this key can take over the account.\n`;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = "elisecurechat-recovery-key.txt";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
