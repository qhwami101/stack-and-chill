import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import type { ReactNode } from "react";
import * as api from "../data/api";
import { Button, Icon, Link, PasswordInput, Toasts } from "../components/ui";
import { navigate } from "../lib/router";
import type { InputEv } from "../lib/dom";

type Mode = "login" | "register" | "forgot";
const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);

function Frame({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <div className="auth">
      <main className="auth-card" id="main" tabIndex={-1}>
        <div className="brand auth-brand"><span className="brand-mark"><Icon name="code" size={16} /></span><span>Stack & Chill</span></div>
        <h1>{title}</h1>
        {sub ? <p className="muted">{sub}</p> : null}
        {children}
      </main>
      <Toasts />
    </div>
  );
}

export function AuthPage({ initial = "login" }: { initial?: Mode }) {
  const [mode, setMode] = useState<Mode>(initial);
  const [email, setEmail] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [done, setDone] = useState<null | "verify" | "reset">(null); const [choices, setChoices] = useState<string[] | null>(null);
  useEffect(() => { setMsg(null); setDone(null); setChoices(null); }, [mode]);

  async function submit(e: InputEv, techName?: string) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      if (mode === "login") { await api.login(email, password, techName); navigate("/", { replace: true }); }
      else if (mode === "register") { const r = await api.register(email, password); if (r.pendingVerification) setDone("verify"); else { await api.loadSession(); navigate("/", { replace: true }); } }
      else { await api.forgotPassword(email); setDone("reset"); }
    } catch (x) { if (x instanceof api.ApiError && x.code === "choose_account" && x.accounts) setChoices(x.accounts); else setMsg(err(x, "Something went wrong. Try again.")); } finally { setBusy(false); }
  }

  if (choices) return (
    <Frame title="Which account?" sub="This e-mail and password open more than one account.">
      <div className="stack-form">{choices.map((n) => <Button key={n} variant="tinted" busy={busy} onClick={(e) => { void submit(e as unknown as InputEv, n); }}>@{n}</Button>)}
        <button type="button" className="linkish" onClick={() => setChoices(null)}>Back</button></div>
    </Frame>);
  if (done === "verify") return <Frame title="Check your e-mail" sub={`If ${email} can be used for a new account, we've sent a confirmation link. Open it to finish signing up. If that address already has the maximum number of accounts, we've e-mailed its owner to say so instead.`}><p className="hint">No e-mail after a few minutes? Check spam, or try again with the same address.</p><Button onClick={() => { setDone(null); setMode("login"); }}>Back to sign in</Button></Frame>;
  if (done === "reset") return <Frame title="Check your e-mail" sub="If that address has an account, a reset link is on its way. It expires in 30 minutes."><Button onClick={() => { setDone(null); setMode("login"); }}>Back to sign in</Button></Frame>;

  return (
    <Frame title={mode === "login" ? t("Welcome back") : mode === "register" ? t("Create your account") : t("Reset your password")} sub={mode === "register" ? "A home for people who build with code." : undefined}>
      <form className="stack-form" onSubmit={(e: InputEv) => { void submit(e); }} noValidate>
        <div className="field"><label htmlFor="a-email">{t("E-mail")}</label><input id="a-email" className="input" type="email" inputMode="email" autoComplete="email" required value={email} onChange={(e: InputEv) => setEmail(e.target.value)} /></div>
        {mode !== "forgot" ? <div className="field"><label htmlFor="a-pw">{t("Password")}</label><PasswordInput id="a-pw" autoComplete={mode === "login" ? "current-password" : "new-password"} required value={password} onChange={(e: InputEv) => setPassword(e.target.value)} />
          {mode === "register" ? <span className="hint">At least 10 characters. A few random words is stronger than a short mix of symbols.</span> : null}</div> : null}
        {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
        <Button type="submit" variant="primary" busy={busy} disabled={!email || (mode !== "forgot" && !password)}>{mode === "login" ? t("Sign in") : mode === "register" ? t("Create account") : t("Send reset link")}</Button>
      </form>
      <div className="auth-links">
        {mode === "login" ? <><button type="button" className="linkish" onClick={() => setMode("register")}>{t("Create an account")}</button><button type="button" className="linkish" onClick={() => setMode("forgot")}>Forgot password?</button></>
          : <button type="button" className="linkish" onClick={() => setMode("login")}>{t("Back to sign in")}</button>}
      </div>
      <p className="hint">Stack & Chill is an early build. Content shown is created by its users.</p>
    </Frame>
  );
}

/** /verify?token=… — consumes the one-time link and signs the person in. */
export function VerifyPage() {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [state, setState] = useState<"working" | "failed">("working"); const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!token) { setState("failed"); setMsg("This link is incomplete."); return; }
    api.verifyEmail(token).then(() => navigate("/", { replace: true }), (e: unknown) => { setState("failed"); setMsg(err(e, "This link is invalid or has expired.")); });
  }, [token]);
  return state === "working" ? <Frame title="Confirming your e-mail…"><p className="muted" role="status">One moment.</p></Frame>
    : <Frame title="That link didn't work" sub={msg}><Link to="/" className="btn btn-primary">Back to sign in</Link></Frame>;
}

/** /reset?token=… */
export function ResetPage() {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [pw, setPw] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null); const [ok, setOk] = useState(false);
  if (ok) return <Frame title="Password updated" sub="You've been signed out everywhere. Sign in with your new password."><Link to="/" className="btn btn-primary">Sign in</Link></Frame>;
  return (
    <Frame title="Choose a new password">
      <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); setBusy(true); setMsg(null); api.resetPassword(token, pw).then(() => setOk(true), (x: unknown) => setMsg(err(x, "This link is invalid or has expired."))).finally(() => setBusy(false)); }}>
        <div className="field"><label htmlFor="r-pw">New password</label><PasswordInput id="r-pw" autoComplete="new-password" value={pw} onChange={(e: InputEv) => setPw(e.target.value)} /></div>
        {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
        <Button type="submit" variant="primary" busy={busy} disabled={!pw}>Update password</Button>
      </form>
    </Frame>
  );
}
