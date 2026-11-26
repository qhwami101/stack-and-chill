import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { navigate } from "../lib/router";
import { ui, useUi } from "../lib/store";
import type { Ev, InputEv } from "../lib/dom";

const P: Record<string, string> = {
  home: "M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z",
  search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zm9 3-4.2-4.2",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 21h4",
  chat: "M4 5h16v11H9l-5 4z",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 9a7 7 0 0 1 14 0",
  plus: "M12 5v14M5 12h14",
  reply: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v3",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeOff: "M3 3l18 18M10.6 6.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 7.6A16.600 16.600 0 0 0 2 12s3.5 7 10 7a9.700 9.700 0 0 0 4-.9M9.900 9.900a3 3 0 0 0 4.200 4.200",
  code: "m8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5h.01",
  fire: "M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-4-1-6 1-9z",
  mind: "M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V4a3 3 0 0 0-3 0zm6 0a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1",
  bug: "M9 7a3 3 0 0 1 6 0M7 11h10v3a5 5 0 0 1-10 0zM3 11l4 1M21 11l-4 1M3 19l4-2M21 19l-4-2M12 11v8",
  heart: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.500-7 10-7 10z",
  comment: "M20 12a8 8 0 0 1-11.5 7.200L4 20l1-4A8 8 0 1 1 20 12z",
  repeat: "m17 3 4 4-4 4M3 11V9a2 2 0 0 1 2-2h16M7 21l-4-4 4-4m14 0v2a2 2 0 0 1-2 2H3",
  bookmark: "M6 4h12v17l-6-4-6 4z",
  share: "M12 15V4m0 0L8 8m4-4 4 4M5 13v6h14v-6",
  link: "M10 14a4 4 0 0 0 5.700 0l3-3a4 4 0 0 0-5.700-5.700l-1 1M14 10a4 4 0 0 0-5.700 0l-3 3a4 4 0 0 0 5.700 5.700l1-1",
  copy: "M9 9h11v11H9zM5 15V4h11",
  check: "m5 12.500 4.500 4.500L19 7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  back: "m15 5-7 7 7 7",
  close: "M6 6l12 12M18 6 6 18",
  sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M5.600 18.400 7 17M17 7l1.400-1.400",
  moon: "M20 14.500A8 8 0 0 1 9.500 4 8 8 0 1 0 20 14.500z",
  shield: "M12 3 5 6v6c0 4.500 3 7.500 7 9 4-1.500 7-4.500 7-9V6z",
  chart: "M5 20V10M12 20V4M19 20v-8",
  flag: "M5 21V4m0 1h12l-2 4 2 4H5",
  users: "M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zm-6 9a6 6 0 0 1 12 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14a6 6 0 0 1 3 6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12l2-1-1.500-3.500-2.200.500a7 7 0 0 0-1.500-1L15.500 4h-3.500L11.500 6.500a7 7 0 0 0-1.500 1L7.800 7 6.300 10.500 8 12l-2 1 1.500 3.500 2.200-.500a7 7 0 0 0 1.500 1l.500 2.500h3.500l.500-2.500a7 7 0 0 0 1.500-1l2.200.500L19 13z",
  sparkle: "M12 3l1.800 5.200L19 10l-5.200 1.800L12 17l-1.800-5.200L5 10l5.200-1.800zM19 17l.7 1.800L21.500 19.500l-1.800.7L19 22l-.7-1.800-1.800-.7 1.800-.7z",
  send: "M4 12 20 4l-4 16-4.500-6.500z",
  download: "M12 4v11m0 0-4-4m4 4 4-4M5 20h14",
  undo: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  dice: "M5 5h14v14H5zM9 9h.01M15 9h.01M12 12h.01M9 15h.01M15 15h.01",
  reset: "M4 12a8 8 0 1 0 3-6.200M4 4v5h5",
  star: "m12 3.500 2.600 5.300 5.800.800-4.200 4.100 1 5.800-5.200-2.700-5.200 2.700 1-5.800L3.600 9.600l5.800-.8z",
  lock: "M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  expand: "m6 9 6 6 6-6",
  trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  edit: "M4 20h4L19 9l-4-4L4 16z",
  pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v8",
  mail: "M4 6h16v12H4zM4 7l8 6 8-6",
  tag: "M4 4h8l8 8-8 8-8-8z",
};

export function Icon({ name, size = 20, fill = false }: { name: string; size?: number; fill?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={P[name] ?? ""} />
    </svg>
  );
}

/** Router-aware anchor: real href (open in new tab, copy link) with client-side navigation on plain clicks. */
export function Link({ to, children, className, label, onNavigate, current }: { to: string; children?: ReactNode; className?: string; label?: string; onNavigate?: () => void; current?: boolean }) {
  return (
    <a
      href={to}
      className={className}
      aria-label={label}
      aria-current={current ? "page" : undefined}
      onClick={(e: Ev) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onNavigate?.();
        navigate(to);
      }}
    >
      {children}
    </a>
  );
}

export function Button({ children, onClick, variant = "plain", disabled, busy, label, type = "button", size = "md", pressed }: {
  children?: ReactNode; onClick?: (e: Ev) => void; variant?: "primary" | "plain" | "tinted" | "danger" | "ghost"; disabled?: boolean; busy?: boolean;
  label?: string; type?: "button" | "submit"; size?: "sm" | "md"; pressed?: boolean;
}) {
  return (
    <button type={type} className={`btn btn-${variant} btn-${size}`} onClick={onClick} disabled={disabled || busy} aria-label={label} aria-busy={busy || undefined} aria-pressed={pressed}>
      {children}
    </button>
  );
}

export function IconButton({ name, label, onClick, active, size = 20, count }: { name: string; label: string; onClick?: (e: Ev) => void; active?: boolean; size?: number; count?: string }) {
  return (
    <button type="button" className={`icon-btn${active ? " is-on" : ""}`} onClick={onClick} aria-label={label} aria-pressed={active}>
      <Icon name={name} size={size} fill={active && (name === "bookmark" || name === "star")} />
      {count ? <span className="icon-btn-n">{count}</span> : null}
    </button>
  );
}

export function Skeleton({ lines = 3, avatar = true }: { lines?: number; avatar?: boolean }) {
  return (
    <div className="skel" aria-hidden="true">
      {avatar ? <div className="skel-av" /> : null}
      <div className="skel-body">{Array.from({ length: lines }, (_, i) => <div key={i} className="skel-line" style={{ width: `${92 - i * 18}%` }} />)}</div>
    </div>
  );
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <svg width="72" height="56" viewBox="0 0 72 56" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><rect x="6" y="6" width="60" height="44" rx="10" opacity=".35" /><path d="M22 24l-6 6 6 6M50 24l6 6-6 6M40 20l-8 20" /></svg>
      <h3>{title}</h3>
      {hint ? <p>{hint}</p> : null}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="empty" role="alert">
      <h3>Something went wrong</h3>
      <p>{message}</p>
      <Button variant="tinted" onClick={onRetry}>Try again</Button>
    </div>
  );
}

export function Toasts() {
  const { toasts } = useUi();
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          <span>{t.text}</span>
          {t.action ? <button type="button" className="toast-act" onClick={() => { t.action?.run(); ui.dismiss(t.id); }}>{t.action.label}</button> : null}
        </div>
      ))}
    </div>
  );
}

/** Modal sheet: bottom sheet on phones, centred dialog on larger screens. Escape closes; focus is trapped and restored. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const focusables = () => Array.from(el?.querySelectorAll<HTMLElement>("button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])") ?? []).filter((n) => !n.hasAttribute("disabled"));
    (focusables()[1] ?? focusables()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab") return;
      const f = focusables();
      const first = f[0], last = f[f.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("no-scroll");
    return () => { document.removeEventListener("keydown", onKey); document.body.classList.remove("no-scroll"); prev?.focus(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="scrim" onClick={(e: Ev) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="sheet-grab" aria-hidden="true" />
        <div className="sheet-head"><h2>{title}</h2><IconButton name="close" label="Close" onClick={onClose} /></div>
        {children}
      </div>
    </div>
  );
}

/** Password input with a show/hide toggle: open eye reveals the password, closed eye hides it again (dots). Reverts to hidden on blur-away is NOT done on purpose: the user's choice stays until they toggle. */
export function PasswordInput(props: { id: string; value: string; onChange: (e: InputEv) => void; autoComplete?: string; required?: boolean; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="pw-wrap">
      <input {...props} className="input pw-input" type={shown ? "text" : "password"} spellCheck={false} autoCapitalize="none" autoCorrect="off" />
      <button type="button" className="pw-toggle" aria-label={shown ? "Hide password" : "Show password"} aria-pressed={shown} onClick={() => setShown(!shown)}>
        <Icon name={shown ? "eyeOff" : "eye"} size={20} />
      </button>
    </div>
  );
}
