import { Eye, EyeOff, X } from "lucide-react";
import {
  type ButtonHTMLAttributes,
  createContext,
  type InputHTMLAttributes,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { explain } from "../lib/api";
import type { Engine } from "../lib/engine";

// --- engine access

const EngineContext = createContext<Engine | null>(null);
export const EngineProvider = EngineContext.Provider;
export function useEngine(): Engine {
  const engine = useContext(EngineContext)!;
  useSyncExternalStore(engine.subscribe, () => engine.version);
  return engine;
}

// --- toasts

const ToastContext = createContext<(text: string) => void>(() => {});
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  const show = useCallback((text: string) => setToast({ text, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="toast-region" role="status">
        {toast && <div className="toast" key={toast.id}>{toast.text}</div>}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

/** Wraps an async action: tracks progress and reports failures in plain words. */
export function useAction(): [busy: boolean, run: (work: () => Promise<unknown>) => Promise<boolean>] {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (work: () => Promise<unknown>) => {
      setBusy(true);
      try {
        await work();
        return true;
      } catch (err) {
        toast(explain(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return [busy, run];
}

// --- controls

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "plain" | "danger"; busy?: boolean };
export function Button({ tone = "plain", busy, disabled, children, className = "", ...rest }: ButtonProps) {
  return (
    <button type="button" className={`button ${tone} ${className}`} disabled={disabled || busy} aria-busy={busy} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({ label, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...rest}>
      {children}
    </button>
  );
}

export function Field({ label, hint, error, type, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = type === "password";
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="field-box">
        <input id={id} type={secret && shown ? "text" : type} aria-describedby={hint || error ? `${id}-hint` : undefined} aria-invalid={!!error} {...rest} />
        {secret && (
          <IconButton label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}>
            {shown ? <EyeOff /> : <Eye />}
          </IconButton>
        )}
      </div>
      {(error || hint) && <p id={`${id}-hint`} className={error ? "field-error" : "field-hint"}>{error || hint}</p>}
    </div>
  );
}

export function Switch({ label, hint, checked, onChange, disabled }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="row">
      <div className="row-text">
        <label htmlFor={id}>{label}</label>
        {hint && <p>{hint}</p>}
      </div>
      <input id={id} type="checkbox" role="switch" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

// --- avatar

const HUES = [212, 28, 158, 340, 48, 262, 186, 8];
export function Avatar({ name, src, id = name, size = 44, online }: { name: string; src?: string; id?: string; size?: number; online?: boolean }) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, "--hue": HUES[h % HUES.length] } as React.CSSProperties} aria-hidden>
      {src ? <img src={src} alt="" /> : initials}
      {online && <i className="online-dot" />}
    </span>
  );
}

// --- dialog

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current!;
    if (!el.open) el.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? "wide" : ""}`}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-body">
        <header>
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" onClick={onClose}><X /></IconButton>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export type Confirmation = { title: string; body: string; action: string; danger?: boolean; run: () => Promise<unknown> };
export function Confirm({ ask, onClose }: { ask: Confirmation; onClose: () => void }) {
  const [busy, run] = useAction();
  return (
    <Dialog title={ask.title} onClose={onClose}>
      <p className="dialog-text">{ask.body}</p>
      <footer>
        <Button onClick={onClose}>Cancel</Button>
        <Button tone={ask.danger ? "danger" : "primary"} busy={busy} onClick={async () => (await run(ask.run)) && onClose()}>{ask.action}</Button>
      </footer>
    </Dialog>
  );
}

// --- popup menu, placed on top of everything so nothing clips it

export type MenuItem = { label: string; icon: ReactNode; danger?: boolean; run: () => void };
export type Anchor = { x: number; y: number };
export function Menu({ at, items, top, onClose }: { at: Anchor; items: MenuItem[]; top?: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showPopover();
    const box = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(at.x, innerWidth - box.width - 8))}px`;
    el.style.top = `${at.y + box.height > innerHeight - 8 ? Math.max(8, at.y - box.height) : at.y}px`;
    const back = document.activeElement as HTMLElement | null;
    el.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => back?.focus?.();
  }, [at]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...ref.current!.querySelectorAll<HTMLElement>("[role=menuitem]")];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
  };
  return (
    <div ref={ref} popover="auto" role="menu" className="menu" onKeyDown={move} onToggle={(e) => e.newState === "closed" && onClose()}>
      {top}
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          className={item.danger ? "danger" : ""}
          onClick={() => {
            onClose();
            item.run();
          }}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function Mark({ size = 40 }: { size?: number }) {
  return (
    <svg className="mark" width={size} height={size * 0.72} viewBox="0 0 100 72" aria-hidden>
      <rect x="1" y="1" width="98" height="70" rx="11" fill="var(--marigold)" />
      <path d="M10 13l33.500 27a10 10 0 0 0 13 0L90 13" fill="none" stroke="#1b2a52" strokeWidth="6.500" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
