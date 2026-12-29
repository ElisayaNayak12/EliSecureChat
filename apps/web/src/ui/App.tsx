import { Component, type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { Calls } from "../lib/calls";
import { Engine } from "../lib/engine";
import { Vault } from "../lib/vault";
import { Button, EngineProvider, Field, Mark, ToastProvider } from "./kit";
import { Shell } from "./Shell";
import { Welcome } from "./Welcome";

type Stage =
  | { at: "loading" }
  | { at: "insecure" }
  | { at: "elsewhere" }
  | { at: "welcome"; vault: Vault }
  | { at: "locked"; vault: Vault }
  | { at: "ready"; engine: Engine; calls: Calls };

export function App() {
  return (
    <CrashGuard>
      <ToastProvider>
        <Boot />
      </ToastProvider>
    </CrashGuard>
  );
}

let running: Engine | null = null;

function Boot() {
  const [stage, setStage] = useState<Stage>({ at: "loading" });

  const ready = useCallback(async (vault: Vault) => {
    const engine = await Engine.load(vault);
    running = engine;
    engine.start();
    setStage({ at: "ready", engine, calls: new Calls(engine) });
  }, []);

  /** Only one tab may use the keys at a time: two would corrupt the ratchet. */
  const claim = useCallback(
    (steal: boolean) => {
      void navigator.locks
        .request("eli-secure-chat", steal ? { steal: true } : { ifAvailable: true }, async (lock) => {
          if (!lock) return setStage({ at: "elsewhere" });
          const { vault, state } = await Vault.connect();
          if (state === "open") await ready(vault);
          else setStage({ at: state === "locked" ? "locked" : "welcome", vault });
          await new Promise(() => {}); // hold the lock until this tab closes
        })
        .catch((err: unknown) => {
          running?.stop();
          if ((err as Error).name === "AbortError") setStage({ at: "elsewhere" });
          else throw err;
        });
    },
    [ready],
  );

  useEffect(() => {
    if (!window.isSecureContext) setStage({ at: "insecure" });
    else claim(false);
  }, [claim]);

  switch (stage.at) {
    case "loading":
      return <div className="center-page"><Mark size={64} /></div>;
    case "insecure":
      return (
        <Notice title="Open this over HTTPS">
          Browsers only allow encryption on secure pages. Use an https:// address, or http://localhost on this computer.
        </Notice>
      );
    case "elsewhere":
      return (
        <Notice title="EliSecureChat is open in another tab" action={<Button tone="primary" onClick={() => claim(true)}>Use it here</Button>}>
          Your keys can only be used in one tab at a time.
        </Notice>
      );
    case "welcome":
      return <Welcome vault={stage.vault} onReady={() => ready(stage.vault)} />;
    case "locked":
      return <Unlock vault={stage.vault} onOpen={() => ready(stage.vault)} />;
    case "ready":
      return (
        <EngineProvider value={stage.engine}>
          <Shell calls={stage.calls} />
        </EngineProvider>
      );
  }
}

export function Notice({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <main className="center-page">
      <Mark size={64} />
      <h1>{title}</h1>
      <p>{children}</p>
      {action}
    </main>
  );
}

function Unlock({ vault, onOpen }: { vault: Vault; onOpen: () => Promise<void> }) {
  const [passcode, setPasscode] = useState("");
  const [state, setState] = useState<"idle" | "checking" | "wrong">("idle");
  const [forgot, setForgot] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState("checking");
    if (await vault.unlock(passcode)) await onOpen();
    else {
      setState("wrong");
      setPasscode("");
    }
  };
  return (
    <main className="center-page">
      <Mark size={64} />
      <h1>Unlock EliSecureChat</h1>
      <form onSubmit={submit} className="narrow">
        <Field
          label="Passcode" type="password" autoFocus autoComplete="off" value={passcode}
          onChange={(e) => setPasscode(e.target.value)} error={state === "wrong" ? "That passcode isn't right. Try again." : undefined}
        />
        <Button type="submit" tone="primary" busy={state === "checking"} disabled={!passcode}>{state === "checking" ? "Unlocking…" : "Unlock"}</Button>
      </form>
      {forgot ? (
        <div className="narrow">
          <p>There's no way around the passcode. You can erase this device and sign in again with your password and recovery key. The messages stored here will be lost.</p>
          <Button tone="danger" onClick={async () => { await vault.wipe(); location.reload(); }}>Erase this device</Button>
        </div>
      ) : (
        <button type="button" className="link" onClick={() => setForgot(true)}>Forgot your passcode?</button>
      )}
    </main>
  );
}

class CrashGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Notice title="Something went wrong" action={<Button tone="primary" onClick={() => location.reload()}>Reload</Button>}>
        Your messages are safe on this device. Reload to continue.
      </Notice>
    );
  }
}
