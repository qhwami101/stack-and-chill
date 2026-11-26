import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { A, ApiError, type AdminSession, type Finding, type ScanFull } from "./adminApi";
import { useMe } from "../data/session";
import { Button, Empty, ErrorState, Icon, Link, PasswordInput, Sheet, Skeleton, Toasts } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { compact, timeAgo } from "../lib/format";
import { ui } from "../lib/store";
import type { InputEv } from "../lib/dom";

const SECTIONS = [
  { id: "overview", label: "Overview", icon: "chart", perm: "analytics.read" },
  { id: "users", label: "Users", icon: "users", perm: "users.read" },
  { id: "moderation", label: "Moderation", icon: "flag", perm: "reports.read" },
  { id: "admins", label: "Administrators", icon: "shield", perm: "admins.read" },
  { id: "platform", label: "Platform", icon: "settings", perm: "settings.read" },
  { id: "audit", label: "Audit log", icon: "link", perm: "audit.read" },
  { id: "site-audit", label: "Site audit", icon: "check", perm: "scans.read" },
  { id: "ops", label: "Operations", icon: "code", perm: "ops.read" },
] as const;

const msg = (e: unknown, f = "Something went wrong") => (e instanceof Error ? e.message : f);

/** Runs an admin action; if the server wants a (fresh) password confirmation, asks for it and retries once. */
type Elevator = <T>(fn: () => Promise<T>) => Promise<T>;
const ElevCtx: { run: Elevator } = { run: (fn) => fn() };

export default function AdminConsole({ section }: { section: string }) {
  const me = useMe();
  const sess = useAsync<AdminSession | null>(() => A.session().catch((e: unknown) => { if (e instanceof ApiError && (e.status === 404 || e.status === 401)) return null; throw e; }), [me?.id]);
  const [prompt, setPrompt] = useState<null | { resolve: () => void; reject: (e: unknown) => void; fresh: boolean }>(null);

  ElevCtx.run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    try { return await fn(); } catch (e) {
      if (e instanceof ApiError && (e.code === "elevation_required" || e.code === "fresh_elevation_required")) {
        await new Promise<void>((resolve, reject) => setPrompt({ resolve, reject, fresh: e.code === "fresh_elevation_required" }));
        return fn();
      }
      throw e;
    }
  }, []);

  if (sess.loading) return <div className="app" style={{ display: "grid", placeItems: "center", minHeight: "60dvh" }}><p className="muted" role="status">Loading…</p></div>;
  // Non-admins get the same "not found" page as any unknown URL: the console's existence isn't confirmed.
  if (!sess.data) return <div className="app" style={{ display: "grid", placeItems: "center", minHeight: "60dvh" }}><Empty title="Page not found" hint="The link may be wrong or the page moved." action={<Link to="/" className="btn btn-primary">Go home</Link>} /><Toasts /></div>;
  const s = sess.data;
  if (!s.elevated) return <ElevateGate s={s} onDone={sess.reload} />;
  const allowed = SECTIONS.filter((x) => s.permissions.includes(x.perm));
  const cur = allowed.find((x) => x.id === section)?.id ?? allowed[0]?.id ?? "overview";
  return (
    <div className="admin">
      <nav className="admin-nav" aria-label="Admin sections">
        <Link to="/" className="brand" label="Back to Stack & Chill"><Icon name="back" size={18} /> Stack & Chill</Link>
        {allowed.map((x) => <Link key={x.id} to={`/admin/${x.id}`} current={cur === x.id}><Icon name={x.icon} size={16} />{x.label}</Link>)}
        <span className="admin-role">{s.roleName}</span>
      </nav>
      <main className="admin-body" id="main">
        {cur === "overview" ? <Overview /> : cur === "users" ? <Users s={s} /> : cur === "moderation" ? <Moderation s={s} /> : cur === "admins" ? <Admins s={s} />
          : cur === "platform" ? <Platform s={s} /> : cur === "audit" ? <AuditLog /> : cur === "site-audit" ? <SiteAudit s={s} /> : <Ops s={s} />}
      </main>
      {prompt ? <ElevateDialog fresh={prompt.fresh} onDone={() => { prompt.resolve(); setPrompt(null); }} onCancel={() => { prompt.reject(new Error("Confirmation cancelled")); setPrompt(null); }} /> : null}
      <Toasts />
    </div>
  );
}

function ElevateGate({ s, onDone }: { s: AdminSession; onDone: () => void }) {
  return (
    <div className="auth"><main className="auth-card" id="main" tabIndex={-1}>
      <h1>Confirm it's you</h1><p className="muted">Signed in as {s.roleName}. Enter your password to open the admin console. Access lasts {s.elevationMinutes} minutes.</p>
      <ElevateForm onDone={onDone} /></main><Toasts /></div>
  );
}
function ElevateForm({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [needCode, setNeedCode] = useState(false); const [needEnrol, setNeedEnrol] = useState(false);
  const [busy, setBusy] = useState(false); const [m, setM] = useState<string | null>(null);
  if (needEnrol) return <MfaSetup password={pw} onDone={() => { setNeedEnrol(false); setNeedCode(true); setCode(""); setM("Two-factor is on. Enter a fresh code from your app to continue."); }} />;
  return (
    <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); setBusy(true); setM(null);
      A.elevate(pw, needCode ? code : undefined).then(onDone, (x: unknown) => {
        if (x instanceof ApiError && x.code === "mfa_required") { setNeedCode(true); setM(null); }
        else if (x instanceof ApiError && x.code === "mfa_enrollment_required") { setNeedEnrol(true); }
        else setM(msg(x, "Couldn't confirm"));
      }).finally(() => setBusy(false)); }}>
      <div className="field"><label htmlFor="el-pw">Password</label><PasswordInput id="el-pw" autoComplete="current-password" autoFocus={!needCode} value={pw} onChange={(e: InputEv) => setPw(e.target.value)} /></div>
      {needCode ? <div className="field"><label htmlFor="el-code">Authenticator code</label><input id="el-code" className="input" inputMode="text" autoComplete="one-time-code" autoFocus value={code} onChange={(e: InputEv) => setCode(e.target.value)} /><p className="hint">Enter the 6-digit code, or one of your recovery codes.</p></div> : null}
      {m ? <p className="hint bad" role="alert">{m}</p> : null}
      <div className="row">{onCancel ? <Button onClick={onCancel}>Cancel</Button> : <Link to="/" className="btn">Back</Link>}<Button type="submit" variant="primary" busy={busy} disabled={!pw || (needCode && !code)}>Confirm</Button></div>
    </form>
  );
}
/** Two-factor setup: shows the key to enter in an authenticator app (no QR code is generated yet), confirms with a first code, then shows recovery codes once. */
function MfaSetup({ password, onDone }: { password: string; onDone: () => void }) {
  const [step, setStep] = useState<"start" | "confirm" | "codes">("start"); const [pw, setPw] = useState(password);
  const [info, setInfo] = useState<{ secret: string; otpauthUri: string } | null>(null); const [code, setCode] = useState(""); const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false); const [m, setM] = useState<string | null>(null);
  async function run(fn: () => Promise<void>) { setBusy(true); setM(null); try { await fn(); } catch (e) { setM(msg(e, "That didn't work")); } finally { setBusy(false); } }
  if (step === "codes") return (
    <div className="stack-form"><h2 className="section-title">Save your recovery codes</h2>
      <p className="muted">Each code works once if you lose your authenticator. They are shown only now. Store them somewhere safe.</p>
      <pre className="mono" aria-label="Recovery codes" style={{ userSelect: "all" }}>{codes.join("\n")}</pre>
      <Button variant="primary" onClick={onDone}>I've saved them</Button></div>);
  if (step === "confirm" && info) return (
    <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); void run(async () => { const r = await A.mfaConfirm(code); setCodes(r.recoveryCodes); setStep("codes"); }); }}>
      <h2 className="section-title">Add to your authenticator app</h2>
      <p className="muted">In an app such as Google Authenticator, 1Password or Aegis, choose "enter a setup key" and use this key (time-based, 6 digits):</p>
      <p className="mono" style={{ userSelect: "all", fontSize: "1.1rem" }}>{info.secret}</p>
      <div className="field"><label htmlFor="mf-code">Code from the app</label><input id="mf-code" className="input" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e: InputEv) => setCode(e.target.value)} /></div>
      {m ? <p className="hint bad" role="alert">{m}</p> : null}
      <Button type="submit" variant="primary" busy={busy} disabled={code.replace(/\s/g, "").length < 6}>Turn on two-factor</Button></form>);
  return (
    <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); void run(async () => { setInfo(await A.mfaBegin(pw)); setStep("confirm"); }); }}>
      <h2 className="section-title">Set up two-factor authentication</h2>
      <p className="muted">Confirm your password to start.</p>
      <div className="field"><label htmlFor="mf-pw">Password</label><PasswordInput id="mf-pw" autoComplete="current-password" value={pw} onChange={(e: InputEv) => setPw(e.target.value)} /></div>
      {m ? <p className="hint bad" role="alert">{m}</p> : null}
      <Button type="submit" variant="primary" busy={busy} disabled={!pw}>Continue</Button></form>);
}
function MfaPanel() {
  const st = useAsync(() => A.mfaStatus(), []); const [setup, setSetup] = useState(false); const [off, setOff] = useState(false); const [pw, setPw] = useState(""); const [code, setCode] = useState(""); const [m, setM] = useState<string | null>(null);
  return (
    <Panel title="Your two-factor authentication">
      {st.loading && !st.data ? <Skeleton lines={1} /> : st.error ? <ErrorState message={st.error} onRetry={st.reload} /> : setup ? <MfaSetup password="" onDone={() => { setSetup(false); st.reload(); }} /> : st.data?.enabled ? (
        <>
          <p>On. {st.data.recoveryCodesLeft} recovery code{st.data.recoveryCodesLeft === 1 ? "" : "s"} left.</p>
          {st.data.required ? <p className="hint">Required for administrators on this platform, so it can't be turned off.</p> : off ? (
            <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); A.mfaDisable(pw, code).then(() => { setOff(false); setPw(""); setCode(""); st.reload(); }, (x: unknown) => setM(msg(x))); }}>
              <div className="field"><label htmlFor="md-pw">Password</label><PasswordInput id="md-pw" value={pw} onChange={(e: InputEv) => setPw(e.target.value)} /></div>
              <div className="field"><label htmlFor="md-code">Current code</label><input id="md-code" className="input" value={code} onChange={(e: InputEv) => setCode(e.target.value)} /></div>
              {m ? <p className="hint bad" role="alert">{m}</p> : null}
              <div className="row"><Button onClick={() => setOff(false)}>Cancel</Button><Button type="submit" variant="danger" disabled={!pw || !code}>Turn off</Button></div></form>
          ) : <Button onClick={() => setOff(true)}>Turn off…</Button>}
        </>
      ) : <><p>Off. {st.data?.required ? "This platform requires it for administrators." : "Recommended: a password alone protects this console."}</p><Button variant="primary" onClick={() => setSetup(true)}>Set up</Button></>}
    </Panel>
  );
}
function ElevateDialog({ fresh, onDone, onCancel }: { fresh: boolean; onDone: () => void; onCancel: () => void }) {
  return <Sheet open onClose={onCancel} title="Confirm your password"><p className="muted">{fresh ? "This is a high-impact action and needs a fresh confirmation." : "Your admin access expired."}</p><ElevateForm onDone={onDone} onCancel={onCancel} /></Sheet>;
}

/* ─── shared bits ─── */
function Reason({ label = "Reason (recorded in the audit log)", value, onChange }: { label?: string; value: string; onChange: (v: string) => void }) {
  const id = useRef(`r${Math.random().toString(36).slice(2, 7)}`).current;
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} className="input" minLength={5} maxLength={500} value={value} onChange={(e: InputEv) => onChange(e.target.value)} /></div>;
}
const Panel = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => <section className="panel"><div className="row wrap panel-head"><h2 className="section-title spacer">{title}</h2>{action}</div>{children}</section>;
const Pill = ({ tone, children }: { tone?: "good" | "bad" | "warn"; children: ReactNode }) => <span className={`pill ${tone ?? ""}`}>{children}</span>;
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/* ─── overview ─── */
function Overview() {
  const o = useAsync(() => A.overview(), []);
  const metrics = useAsync(() => A.metrics(), []);
  const [metric, setMetric] = useState("registrations"); const [days, setDays] = useState(30); const [day, setDay] = useState<string | null>(null);
  const series = useAsync(() => A.series(metric, days), [metric, days]);
  const detail = useAsync(() => (day ? A.day(day) : Promise.resolve(null)), [day]);
  if (o.loading) return <Skeleton lines={4} />;
  if (o.error || !o.data) return <ErrorState message={o.error ?? "Couldn't load"} onRetry={o.reload} />;
  const d = o.data; const pts = series.data?.points ?? []; const max = Math.max(1, ...pts.map((p) => p.value));
  const kpi = (label: string, v: string | number, note?: string) => <div className="kpi" key={label}><b>{v}</b><span>{label}</span>{note ? <small>{note}</small> : null}</div>;
  return (
    <>
      <h1>Overview</h1>
      <p className="hint">Every number below is computed from the database ({timeAgo(d.generatedAt) === "now" ? "just now" : timeAgo(d.generatedAt) + " ago"}). Nothing is estimated or sample data.</p>
      <div className="kpis">
        {kpi("Users", compact(d.users.total), `${d.users.newToday} today · ${d.users.new7d} this week`)}
        {kpi("DAU / WAU / MAU", `${d.users.dau} / ${d.users.wau} / ${d.users.mau}`)}
        {kpi("Day-7 retention", d.retention.day7.rate === null ? "—" : `${d.retention.day7.rate}%`, d.retention.day7.cohort ? `of ${d.retention.day7.cohort} users` : "needs users older than 7 days")}
        {kpi("Day-30 retention", d.retention.day30.rate === null ? "—" : `${d.retention.day30.rate}%`, d.retention.day30.cohort ? `of ${d.retention.day30.cohort} users` : "needs users older than 30 days")}
        {kpi("Posts", compact(d.content.posts), `${d.content.snippets} snippets · ${d.content.memes} memes`)}
        {kpi("Comments", compact(d.content.comments))}
        {kpi("Reactions", compact(d.content.reactions))}
        {kpi("Open reports", d.moderation.openReports, `${d.moderation.openAppeals} appeals · ${d.moderation.pendingDeletions} deletions`)}
        {kpi("Upload storage", fmtBytes(d.storage.uploadBytes), `${d.content.media} files`)}
        {kpi("API errors (24h)", d.api.errorRatePct === null ? "—" : `${d.api.errorRatePct}%`, `${d.api.requests24h} requests · p95 ${d.api.p95Ms ?? "—"} ms`)}
      </div>
      {d.chainOk === false ? <p className="hint bad" role="alert">The admin audit log failed its integrity check. Investigate immediately.</p> : null}
      <Panel title="Trend" action={<span className="row">
        <label className="sr" htmlFor="m-sel">Metric</label><select id="m-sel" className="select" value={metric} onChange={(e: InputEv) => { setMetric(e.target.value); setDay(null); }}>{(metrics.data ?? ["registrations"]).map((m) => <option key={m} value={m}>{m.replace("_", " ")}</option>)}</select>
        <label className="sr" htmlFor="d-sel">Range</label><select id="d-sel" className="select" value={days} onChange={(e: InputEv) => setDays(Number(e.target.value))}>{[7, 30, 90].map((n) => <option key={n} value={n}>{n} days</option>)}</select>
        <Button size="sm" onClick={() => { void A.csv(days).then((r) => { const url = URL.createObjectURL(new Blob([r.csv], { type: "text/csv" })); const a = document.createElement("a"); a.href = url; a.download = r.filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); }, (e: unknown) => ui.toast(msg(e), "bad")); }}><Icon name="download" size={14} />CSV</Button></span>}>
        {series.loading && !series.data ? <Skeleton lines={2} /> : (
          <div className="bars tall" role="group" aria-label={`${metric.replace("_", " ")} per day, last ${days} days. Select a bar for details.`}>
            {pts.map((p) => <button key={p.day} type="button" className={`bar ${day === p.day ? "on" : ""}`} aria-label={`${p.day}: ${p.value}`} aria-pressed={day === p.day} title={`${p.day}: ${p.value}`} onClick={() => setDay(day === p.day ? null : p.day)}><i style={{ height: `${(p.value / max) * 100}%` }} /></button>)}
          </div>)}
        <p className="hint">Peak {max} · total {pts.reduce((s, p) => s + p.value, 0)} · select a day to drill down.</p>
        {day ? <div className="drill" aria-live="polite"><h3 className="section-title">{day}</h3>{detail.loading ? <Skeleton lines={1} /> : <pre className="code-plain">{JSON.stringify(detail.data, null, 2)}</pre>}</div> : null}
      </Panel>
    </>
  );
}

/* ─── users ─── */
function Users({ s }: { s: AdminSession }) {
  const [q, setQ] = useState(""); const [status, setStatus] = useState(""); const [sel, setSel] = useState<string | null>(null);
  const [term, setTerm] = useState(""); useEffect(() => { const t = setTimeout(() => setTerm(q), 250); return () => clearTimeout(t); }, [q]);
  const list = useAsync(() => A.users(term, status, null), [term, status]);
  return (
    <>
      <h1>Users</h1>
      {s.permissions.includes("users.virtual") ? <VirtualPanel /> : null}
      <div className="row wrap"><div className="field"><label htmlFor="uq">Search Tech Name, name or ID</label><input id="uq" className="input" value={q} onChange={(e: InputEv) => setQ(e.target.value)} /></div>
        <div className="field"><label htmlFor="us">Status</label><select id="us" className="select" value={status} onChange={(e: InputEv) => setStatus(e.target.value)}><option value="">Any</option>{["active", "restricted", "suspended", "deleted"].map((x) => <option key={x}>{x}</option>)}</select></div></div>
      {list.loading && !list.data ? <Skeleton lines={3} /> : list.error ? <ErrorState message={list.error} onRetry={list.reload} /> : (
        <div className="table-wrap"><table className="table"><thead><tr><th>Tech Name</th><th>Status</th><th>E-mail</th><th>Joined</th><th>Last seen</th><th><span className="sr">Actions</span></th></tr></thead><tbody>
          {(list.data?.items ?? []).map((u) => <tr key={u.id}><td><b>@{u.techName ?? "—"}</b>{u.verified ? " ✓" : ""}{u.isAdmin ? <Pill>admin</Pill> : null}<br /><span className="muted">{u.displayName}</span></td><td><Pill tone={u.status === "active" ? "good" : u.status === "suspended" ? "bad" : "warn"}>{u.status}</Pill></td><td>{u.emailMasked}</td><td>{timeAgo(u.joined)}</td><td>{u.lastSeen ? timeAgo(u.lastSeen) : "—"}</td><td><Button size="sm" onClick={() => setSel(u.id)}>Open</Button></td></tr>)}
        </tbody></table></div>)}
      {(list.data?.items ?? []).length === 0 && !list.loading ? <Empty title="No users match" /> : null}
      {sel ? <UserDrawer id={sel} s={s} onClose={() => { setSel(null); list.reload(); }} /> : null}
    </>
  );
}

function VirtualPanel() {
  const q = useAsync(() => A.virtualList(), []);
  const rows = q.data ?? [];
  const [n, setN] = useState(5); const [busy, setBusy] = useState(false);
  const [ann, setAnn] = useState(""); const [asId, setAsId] = useState(""); const [text, setText] = useState(""); const [to, setTo] = useState(""); const [sel, setSel] = useState<string[]>([]);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await ElevCtx.run(fn); ui.toast(ok, "good"); q.reload(); } catch (e) { ui.toast(msg(e), "bad"); } finally { setBusy(false); } };
  const toggle = (id: string) => setSel((x) => (x.includes(id) ? x.filter((v) => v !== id) : [...x, id]));
  return (
    <section className="panel" aria-labelledby="vh">
      <h2 id="vh" className="section-title">Simulated accounts</h2>
      <p className="muted">Test accounts with no e-mail and no password, so nobody can sign in as them. Up to 5 of them. They carry a visible “Simulated” label and can only interact with each other. They can’t follow, comment on, react to or message real users, and no one’s real private messages are touched. Every action is audited.</p>
      <div className="row wrap">
        <div className="field"><label htmlFor="vn">How many (1–5)</label><input id="vn" className="input" type="number" min={1} max={5} value={n} onChange={(e: InputEv) => setN(Math.max(1, Math.min(5, Number(e.target.value) || 1)))} /></div>
        <Button variant="primary" busy={busy} onClick={() => { void run(() => A.virtualCreate(n), `${n} simulated account${n === 1 ? "" : "s"} created`); }}>Create</Button>
        <Button busy={busy} disabled={sel.length < 2} onClick={() => { void run(async () => { const r = await A.virtualSimulate(sel); ui.toast(`Simulated: ${r.follows} follows, ${r.posts} posts, ${r.comments} comments, ${r.messages} messages`, "good"); }, "Simulation finished"); }}>Simulate activity ({sel.length} selected)</Button>
      </div>
      <div className="stack-form"><h3 className="section-title">Community bot</h3>
        <p className="muted">One clearly labelled automated account that real people can find, follow and message. It only replies when someone writes to it first, always says it is a bot, and your announcements from it are audited.</p>
        <div className="row wrap"><Button busy={busy} onClick={() => { void run(() => A.botCreate(), "Community bot created"); }}>Create the bot</Button></div>
        <div className="field"><label htmlFor="bp">Announcement from the bot</label><textarea id="bp" className="input" rows={2} maxLength={2000} value={ann} onChange={(e: InputEv) => setAnn(e.target.value)} /></div>
        <Button busy={busy} disabled={!ann.trim()} onClick={() => { void run(() => A.botPost(ann), "Announcement posted").then(() => setAnn("")); }}>Post as the bot</Button></div>
      {rows.length === 0 ? <p className="muted">None yet.</p> : (
        <div className="table-wrap"><table className="table"><thead><tr><th>Select</th><th>Account</th><th>Posts</th><th><span className="sr">Remove</span></th></tr></thead><tbody>
          {rows.map((r) => <tr key={r.id}><td><input type="checkbox" aria-label={`Select ${r.techName ?? r.id}`} checked={sel.includes(r.id)} onChange={() => toggle(r.id)} /></td><td><b>@{r.techName}</b><br /><span className="muted">{r.displayName}</span></td><td>{r.posts}</td>
            <td><Button variant="danger" size="sm" busy={busy} onClick={() => { if (confirm(`Erase @${r.techName}?`)) void run(() => A.virtualDelete(r.id), "Removed"); }}>Erase</Button></td></tr>)}
        </tbody></table></div>)}
      {rows.length > 0 ? (
        <div className="stack-form"><h3 className="section-title">Act as one account</h3>
          <div className="field"><label htmlFor="va">Acting as</label><select id="va" className="select" value={asId} onChange={(e: InputEv) => setAsId(e.target.value)}><option value="">Choose…</option>{rows.map((r) => <option key={r.id} value={r.id}>@{r.techName}</option>)}</select></div>
          <div className="field"><label htmlFor="vt">Text</label><textarea id="vt" className="input" rows={2} maxLength={1000} value={text} onChange={(e: InputEv) => setText(e.target.value)} /></div>
          <div className="field"><label htmlFor="vto">Send to (simulated account)</label><select id="vto" className="select" value={to} onChange={(e: InputEv) => setTo(e.target.value)}><option value="">Choose…</option>{rows.filter((r) => r.id !== asId).map((r) => <option key={r.id} value={r.id}>@{r.techName}</option>)}</select></div>
          <div className="row wrap">
            <Button busy={busy} disabled={!asId || !text.trim()} onClick={() => { void run(() => A.virtualAct({ action: "post", as: asId, body: text }), "Posted").then(() => setText("")); }}>Post</Button>
            <Button busy={busy} disabled={!asId || !to || !text.trim()} onClick={() => { void run(() => A.virtualAct({ action: "message", as: asId, to: [to], body: text }), "Message sent").then(() => setText("")); }}>Send message</Button>
            <Button busy={busy} disabled={!asId || !to} onClick={() => { void run(() => A.virtualAct({ action: "follow", as: asId, target: to, on: true }), "Followed"); }}>Follow</Button>
          </div>
        </div>) : null}
    </section>
  );
}

function UserDrawer({ id, s, onClose }: { id: string; s: AdminSession; onClose: () => void }) {
  const u = useAsync(() => A.user(id), [id]);
  const [action, setAction] = useState("warn"); const [reason, setReason] = useState(""); const [days, setDays] = useState(7); const [busy, setBusy] = useState(false);
  const can = (p: string) => s.permissions.includes(p);
  async function run(fn: () => Promise<unknown>, ok: string) { setBusy(true); try { await ElevCtx.run(fn); ui.toast(ok, "good"); setReason(""); u.reload(); } catch (e) { ui.toast(msg(e), "bad"); } finally { setBusy(false); } }
  return (
    <Sheet open onClose={onClose} title={u.data ? `@${u.data.techName ?? "unnamed"}` : "User"}>
      <div>
        {u.loading ? <Skeleton lines={3} /> : u.error || !u.data ? <ErrorState message={u.error ?? "Not found"} onRetry={u.reload} /> : (
          <>
            <p className="muted">ID {u.data.id}<br />{u.data.emailMasked} {u.data.emailVerified ? "(verified)" : "(unverified)"} · joined {timeAgo(u.data.joined)} · <Pill tone={u.data.status === "active" ? "good" : "warn"}>{u.data.status}</Pill>{u.data.restrictedUntil ? ` until ${new Date(u.data.restrictedUntil).toLocaleDateString()}` : ""}</p>
            <p>{u.data.counts.posts} posts · {u.data.counts.comments} comments · {u.data.counts.reportsAgainst} reports against</p>
            <p className="hint">Private messages are not visible to administrators. A message appears in the moderation queue only if a participant reports it.</p>
            {can("users.moderate") ? <div className="stack-form"><h3 className="section-title">Take action</h3>
              <div className="row wrap"><label className="sr" htmlFor="ac">Action</label><select id="ac" className="select" value={action} onChange={(e: InputEv) => setAction(e.target.value)}>{["warn", "restrict", "suspend", "reinstate"].map((x) => <option key={x}>{x}</option>)}</select>
                {action === "restrict" ? <><label className="sr" htmlFor="dy">Days</label><input id="dy" className="input" type="number" min={1} max={90} value={days} onChange={(e: InputEv) => setDays(Number(e.target.value))} style={{ width: 90 }} /></> : null}</div>
              <Reason value={reason} onChange={setReason} />
              <div className="row"><Button variant="primary" busy={busy} disabled={reason.trim().length < 5} onClick={() => { void run(() => A.moderate(id, { action, reason, ...(action === "restrict" ? { days } : {}) }), `Action recorded: ${action}`); }}>Apply</Button>
                {can("users.verify") ? <Button busy={busy} disabled={reason.trim().length < 5} onClick={() => { void run(() => A.verify(id, !u.data!.verified, reason), u.data!.verified ? "Verification removed" : "Account verified"); }}>{u.data.verified ? "Remove verified badge" : "Verify account"}</Button> : null}</div></div> : null}
            <h3 className="section-title">Moderation history</h3>
            {u.data.history.length === 0 ? <p className="muted">None.</p> : u.data.history.map((h) => <div className="list-row" key={h.id}><span className="grow" style={{ whiteSpace: "normal" }}><b>{h.action}</b><span className="muted">{h.reason}</span></span></div>)}
            {u.data.auditEvents?.length ? <><h3 className="section-title">Admin audit events</h3>{u.data.auditEvents.map((a) => <div className="list-row" key={a.seq}><span className="grow"><b>{a.action}</b><span className="muted">{a.actor_label} · {timeAgo(a.at)}</span></span></div>)}</> : null}
          </>)}
      </div>
    </Sheet>
  );
}

/* ─── moderation ─── */
function Moderation({ s }: { s: AdminSession }) {
  const [tab, setTab] = useState<"open" | "resolved" | "appeals" | "deletions">("open");
  return (
    <>
      <h1>Moderation</h1>
      <div className="chips" role="tablist" aria-label="Queues">{(["open", "resolved", "appeals", "deletions"] as const).map((t) => <button key={t} type="button" role="tab" className="chip" aria-selected={tab === t} onClick={() => setTab(t)}>{t === "open" ? "Open reports" : t === "resolved" ? "Handled" : t === "appeals" ? "Appeals" : "Deletion requests"}</button>)}</div>
      {tab === "appeals" ? <Appeals /> : tab === "deletions" ? <Deletions s={s} /> : <Reports status={tab === "open" ? "open" : "resolved"} s={s} />}
    </>
  );
}
function Reports({ status, s }: { status: string; s: AdminSession }) {
  const q = useAsync(() => A.reports(status), [status]);
  const [sel, setSel] = useState<string | null>(null); const [resolution, setResolution] = useState("dismiss"); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  async function resolve(id: string) { setBusy(true); try { await ElevCtx.run(() => A.resolve(id, { resolution, note, ...(resolution === "restrict" ? { days: 7 } : {}) })); ui.toast("Report resolved", "good"); setSel(null); setNote(""); q.reload(); } catch (e) { ui.toast(msg(e), "bad"); } finally { setBusy(false); } }
  if (q.loading) return <Skeleton lines={3} />;
  if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />;
  const items = q.data?.items ?? [];
  if (!items.length) return <Empty title={status === "open" ? "The queue is empty" : "Nothing handled yet"} hint="Reports from people appear here." />;
  return (
    <div className="stack">{items.map((r) => (
      <section className="panel" key={r.id}>
        <div className="row wrap"><Pill tone="warn">{r.reason}</Pill><b>{r.targetType}</b>{r.targetUser ? <span className="muted">by @{r.targetUser.techName ?? "unknown"}</span> : null}<span className="spacer" /><span className="muted">{timeAgo(r.at)}</span></div>
        {r.details ? <p>“{r.details}”</p> : null}
        {r.snapshot ? <pre className="code-plain" aria-label="Reported content snapshot">{JSON.stringify(r.snapshot, null, 2)}</pre> : null}
        {status === "open" ? (sel === r.id ? (
          <div className="stack-form"><div className="field"><label htmlFor={`res-${r.id}`}>Decision</label><select id={`res-${r.id}`} className="select" value={resolution} onChange={(e: InputEv) => setResolution(e.target.value)}>
            <option value="dismiss">Dismiss: no violation</option>{s.permissions.includes("content.remove") ? <option value="remove_content">Remove the content</option> : null}{s.permissions.includes("users.moderate") ? <><option value="warn">Warn the author</option><option value="restrict">Restrict the author (7 days)</option><option value="suspend">Suspend the author</option></> : null}</select></div>
            <Reason label="Note (recorded and shown to the author where applicable)" value={note} onChange={setNote} />
            <div className="row"><Button onClick={() => setSel(null)}>Cancel</Button><Button variant="primary" busy={busy} disabled={note.trim().length < 5} onClick={() => { void resolve(r.id); }}>Resolve</Button></div></div>
        ) : <Button size="sm" onClick={() => { setSel(r.id); setResolution("dismiss"); }}>Review</Button>) : <p className="muted">Status: {r.status}{r.note ? ` · ${r.note}` : ""}</p>}
      </section>))}</div>
  );
}
function Appeals() {
  const q = useAsync(() => A.appeals(), []); const [note, setNote] = useState("");
  async function decide(id: string, d: "upheld" | "overturned") { try { await ElevCtx.run(() => A.decideAppeal(id, d, note)); ui.toast("Decision recorded", "good"); setNote(""); q.reload(); } catch (e) { ui.toast(msg(e), "bad"); } }
  if (q.loading) return <Skeleton lines={2} />; if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />;
  if (!(q.data ?? []).length) return <Empty title="No open appeals" />;
  return <div className="stack">{(q.data ?? []).map((a) => <section className="panel" key={a.id}><p><b>{a.action}</b> <span className="muted">· original reason: {a.originalReason}</span></p><p>“{a.message}”</p><Reason label="Decision note (sent to the user)" value={note} onChange={setNote} />
    <div className="row"><Button disabled={note.trim().length < 5} onClick={() => { void decide(a.id, "upheld"); }}>Uphold decision</Button><Button variant="primary" disabled={note.trim().length < 5} onClick={() => { void decide(a.id, "overturned"); }}>Overturn</Button></div></section>)}</div>;
}
function Deletions({ s }: { s: AdminSession }) {
  const q = useAsync(() => A.deletions(), []);
  if (q.loading) return <Skeleton lines={2} />; if (q.error) return <ErrorState message={q.error} onRetry={q.reload} />;
  if (!(q.data ?? []).length) return <Empty title="No pending deletion requests" hint="Accounts are erased automatically after the grace period. Early processing needs a fresh password confirmation." />;
  return <div className="stack">{(q.data ?? []).map((d) => <section className="panel" key={d.id}><p><b>@{d.techName ?? d.userId.slice(0, 8)}</b> <span className="muted">requested {timeAgo(d.requestedAt)} · automatic on {new Date(d.processAfter).toLocaleDateString()}</span></p>
    {s.permissions.includes("users.deletion") ? <Button onClick={() => { const c = prompt(`Type ERASE ${d.techName ?? ""} to permanently erase this account now.`); if (c) void ElevCtx.run(() => A.processDeletion(d.id, c)).then(() => { ui.toast("Account erased", "good"); q.reload(); }, (e: unknown) => ui.toast(msg(e), "bad")); }}>Erase now…</Button> : null}</section>)}</div>;
}

/* ─── administrators ─── */
function Admins({ s }: { s: AdminSession }) {
  const roles = useAsync(() => A.roles(), []); const admins = useAsync(() => A.admins(), []); const inv = useAsync(() => (s.permissions.includes("admins.manage") ? A.invitations() : Promise.resolve([])), []);
  const [email, setEmail] = useState(""); const [role, setRole] = useState(""); const [desc, setDesc] = useState(""); const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false);
  const manage = s.permissions.includes("admins.manage");
  const grantable = (roles.data?.roles ?? []).filter((r) => r.grantable);
  async function act(fn: () => Promise<unknown>, ok: string) { setBusy(true); try { await ElevCtx.run(fn); ui.toast(ok, "good"); setReason(""); admins.reload(); inv.reload(); } catch (e) { ui.toast(msg(e), "bad"); } finally { setBusy(false); } }
  return (
    <>
      <h1>Administrators</h1>
      <MfaPanel />
      <Panel title="Roles">{roles.loading ? <Skeleton lines={2} /> : (roles.data?.roles ?? []).map((r) => <details key={r.id} className="list-row" style={{ display: "block" }}><summary><b>{r.name}</b> <span className="muted">{r.description}</span></summary><p className="hint">{r.permissions.join(", ")}</p></details>)}</Panel>
      <Panel title="Team">
        {admins.loading ? <Skeleton lines={2} /> : admins.error ? <ErrorState message={admins.error} onRetry={admins.reload} /> : (admins.data ?? []).map((a) => (
          <div className="list-row" key={a.userId} style={{ alignItems: "flex-start" }}><span className="grow" style={{ whiteSpace: "normal" }}><b>@{a.techName ?? "—"}{a.isSelf ? " (you)" : ""}</b> <Pill tone={a.status === "active" ? "good" : "warn"}>{a.status}</Pill> <Pill>{a.roleName}</Pill><span className="muted">{a.emailMasked} · last sign-in {a.lastLogin ? timeAgo(a.lastLogin) : "never"}</span></span>
            {manage && !a.isSelf ? <span className="row wrap">
              <label className="sr" htmlFor={`rl-${a.userId}`}>Change role</label><select id={`rl-${a.userId}`} className="select" value={a.role} disabled={busy || reason.trim().length < 5} onChange={(e: InputEv) => { void act(() => A.changeRole(a.userId, e.target.value, reason), "Role changed"); }}>{[...grantable, ...(grantable.some((g) => g.id === a.role) ? [] : (roles.data?.roles ?? []).filter((r) => r.id === a.role))].map((r) => <option key={r.id} value={r.id} disabled={!r.grantable}>{r.name}</option>)}</select>
              <Button size="sm" disabled={busy || reason.trim().length < 5} onClick={() => { void act(() => A.adminStatus(a.userId, a.status === "active" ? "disable" : "enable", reason), a.status === "active" ? "Disabled" : "Enabled"); }}>{a.status === "active" ? "Disable" : "Enable"}</Button>
              <Button size="sm" disabled={busy || reason.trim().length < 5} onClick={() => { void act(() => A.adminStatus(a.userId, "revoke", reason), "Access revoked"); }}>Revoke</Button>
              <Button size="sm" onClick={() => { void act(() => A.revokeSessions(a.userId), "Sessions ended"); }}>End sessions</Button></span> : null}</div>))}
        {manage ? <Reason label="Reason for the change above (required, recorded in the audit log)" value={reason} onChange={setReason} /> : null}
        <p className="hint">You can't change your own role or disable yourself, and the last active Super Administrator can never be removed.</p>
      </Panel>
      {manage ? <Panel title="Invite an administrator">
        <div className="stack-form"><div className="field"><label htmlFor="iv-e">E-mail of an existing account</label><input id="iv-e" className="input" type="email" value={email} onChange={(e: InputEv) => setEmail(e.target.value)} /></div>
          <div className="field"><label htmlFor="iv-r">Role</label><select id="iv-r" className="select" value={role} onChange={(e: InputEv) => setRole(e.target.value)}><option value="">Choose…</option>{grantable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
          <div className="field"><label htmlFor="iv-d">Note (optional)</label><input id="iv-d" className="input" maxLength={200} value={desc} onChange={(e: InputEv) => setDesc(e.target.value)} /></div>
          <div className="row"><Button variant="primary" busy={busy} disabled={!email || !role} onClick={() => { void act(() => A.invite(email, role, desc), "Invitation sent").then(() => { setEmail(""); setRole(""); setDesc(""); }); }}>Send invitation</Button></div></div>
        {(inv.data ?? []).length ? <><h3 className="section-title">Invitations</h3>{(inv.data ?? []).map((i) => <div className="list-row" key={i.id}><span className="grow"><b>{i.emailMasked}</b><span className="muted">{i.role} · {i.status}</span></span>{i.status === "pending" ? <Button size="sm" onClick={() => { void act(() => A.revokeInvite(i.id), "Invitation revoked"); }}>Revoke</Button> : null}</div>)}</> : null}
        <p className="hint">Invitations expire, are single-use, and the invited person must sign in with the invited e-mail. Every change here is written to the audit log.</p>
      </Panel> : null}
      <InviteAccept />
    </>
  );
}
function InviteAccept() {
  const t = new URLSearchParams(location.search).get("token");
  if (!t || !location.pathname.includes("/admin/accept")) return null;
  return <Panel title="Accept invitation"><Button variant="primary" onClick={() => { void A.acceptInvite(t).then(() => { ui.toast("You are now an administrator", "good"); location.assign("/admin"); }, (e: unknown) => ui.toast(msg(e), "bad")); }}>Accept</Button></Panel>;
}

/* ─── platform ─── */
function Platform({ s }: { s: AdminSession }) {
  const q = useAsync(() => A.settings(), []); const ann = useAsync(() => (s.permissions.includes("announcements.manage") ? A.announcements() : Promise.resolve([])), []);
  const coms = useAsync(() => (s.permissions.includes("communities.manage") ? A.communities() : Promise.resolve([])), []);
  const [edit, setEdit] = useState<Record<string, string>>({}); const [t, setT] = useState(""); const [b, setB] = useState(""); const [dy, setDy] = useState(14);
  const write = s.permissions.includes("settings.write");
  if (q.loading) return <Skeleton lines={4} />; if (q.error || !q.data) return <ErrorState message={q.error ?? "Couldn't load"} onRetry={q.reload} />;
  async function save(key: string, cur: unknown) {
    const raw = edit[key]; if (raw === undefined) return;
    const v: unknown = typeof cur === "number" ? Number(raw) : Array.isArray(cur) ? raw.split(",").map((x) => x.trim()).filter(Boolean) : raw;
    try { await ElevCtx.run(() => A.setSetting(key, v)); ui.toast("Setting saved", "good"); setEdit((e) => { const n = { ...e }; delete n[key]; return n; }); q.reload(); } catch (e) { ui.toast(msg(e), "bad"); }
  }
  return (
    <>
      <h1>Platform</h1>
      <Panel title="Settings">{q.data.settings.map((st) => (
        <div className="list-row" key={st.key} style={{ alignItems: "center" }}><span className="grow" style={{ whiteSpace: "normal" }}><b>{st.label}</b><span className="muted">{st.key}{st.public ? " · visible to the app" : ""}</span></span>
          {typeof st.value === "boolean" ? <input type="checkbox" role="switch" aria-label={st.label} checked={st.value} disabled={!write} style={{ width: 24, height: 24 }} onChange={() => { void ElevCtx.run(() => A.setSetting(st.key, !st.value)).then(() => q.reload(), (e: unknown) => ui.toast(msg(e), "bad")); }} />
            : <span className="row"><label className="sr" htmlFor={`s-${st.key}`}>{st.label}</label><input id={`s-${st.key}`} className="input" style={{ width: 200 }} disabled={!write} value={edit[st.key] ?? (Array.isArray(st.value) ? st.value.join(", ") : String(st.value ?? ""))} onChange={(e: InputEv) => setEdit({ ...edit, [st.key]: e.target.value })} />
              {edit[st.key] !== undefined ? <Button size="sm" variant="primary" onClick={() => { void save(st.key, st.value); }}>Save</Button> : null}</span>}</div>))}
      </Panel>
      <Panel title="Feature flags">{q.data.flags.map((f) => <label className="list-row" key={f.key} style={{ cursor: write ? "pointer" : "default" }}><span className="grow" style={{ whiteSpace: "normal" }}><b>{f.key}</b><span className="muted">{f.description}</span></span><input type="checkbox" role="switch" aria-label={f.key} checked={f.enabled} disabled={!write} style={{ width: 24, height: 24 }} onChange={() => { void ElevCtx.run(() => A.setFlag(f.key, !f.enabled)).then(() => q.reload(), (e: unknown) => ui.toast(msg(e), "bad")); }} /></label>)}</Panel>
      <Panel title="Integrations">{q.data.integrations.map((i) => <div className="list-row" key={i.key} style={{ alignItems: "flex-start" }}><span className="grow" style={{ whiteSpace: "normal" }}><b>{i.label}</b><span className="muted">{i.note}</span></span><Pill tone={i.status === "dev-outbox" || i.status === "local-disk" || i.status === "sqlite" ? "warn" : "bad"}>{i.status}</Pill></div>)}<p className="hint">Credentials are never shown or editable here. Configure them in the server environment.</p></Panel>
      {s.permissions.includes("announcements.manage") ? <Panel title="Announcements">
        <div className="stack-form"><div className="field"><label htmlFor="an-t">Title</label><input id="an-t" className="input" maxLength={80} value={t} onChange={(e: InputEv) => setT(e.target.value)} /></div><div className="field"><label htmlFor="an-b">Message</label><textarea id="an-b" className="textarea" rows={2} maxLength={500} value={b} onChange={(e: InputEv) => setB(e.target.value)} /></div>
          <div className="field"><label htmlFor="an-d">Show for (days)</label><input id="an-d" className="input" type="number" min={1} max={90} value={dy} onChange={(e: InputEv) => setDy(Number(e.target.value))} style={{ width: 100 }} /></div>
          <div className="row"><Button variant="primary" disabled={t.trim().length < 3 || b.trim().length < 3} onClick={() => { void ElevCtx.run(() => A.announce(t, b, dy)).then(() => { ui.toast("Announcement published to everyone", "good"); setT(""); setB(""); ann.reload(); }, (e: unknown) => ui.toast(msg(e), "bad")); }}>Publish to all users</Button></div></div>
        {(ann.data ?? []).map((a) => <div className="list-row" key={a.id}><span className="grow" style={{ whiteSpace: "normal" }}><b>{a.title}</b><span className="muted">{a.body} · {a.withdrawnAt ? "withdrawn" : `until ${new Date(a.expiresAt).toLocaleDateString()}`}</span></span>{a.withdrawnAt ? null : <Button size="sm" onClick={() => { void A.withdraw(a.id).then(ann.reload); }}>Withdraw</Button>}</div>)}
      </Panel> : null}
      {s.permissions.includes("communities.manage") ? <Panel title="Communities">{(coms.data ?? []).length === 0 ? <p className="muted">No communities yet.</p> : (coms.data ?? []).map((c) => <div className="list-row" key={c.id}><span className="grow"><b>{c.name}</b><span className="muted">/{c.slug} · {c.members} members · {c.visibility}</span></span><Pill tone={c.status === "active" ? "good" : "warn"}>{c.status}</Pill>
        <Button size="sm" onClick={() => { const r = prompt(`Reason to ${c.status === "active" ? "suspend" : "restore"} this community (5+ characters)`); if (r) void ElevCtx.run(() => A.setCommunity(c.id, c.status === "active" ? "suspended" : "active", r)).then(coms.reload, (e: unknown) => ui.toast(msg(e), "bad")); }}>{c.status === "active" ? "Suspend" : "Restore"}</Button></div>)}</Panel> : null}
    </>
  );
}

/* ─── audit log ─── */
function AuditLog() {
  const [action, setAction] = useState("");
  const q = useAsync(() => A.audit(undefined, action || undefined), [action]); const ev = useAsync(() => A.securityEvents(), []);
  const [more, setMore] = useState<import("./adminApi").AuditRow[]>([]); const [next, setNext] = useState<number | null>(null);
  useEffect(() => { setMore([]); setNext(q.data?.next ?? null); }, [q.data]);
  const rows = [...(q.data?.items ?? []), ...more];
  return (
    <>
      <h1>Audit log</h1>
      {q.data ? <p className={`hint ${q.data.chain.ok ? "good" : "bad"}`} role="status">{q.data.chain.ok ? `Integrity check passed across ${q.data.chain.checked} entries.` : `Integrity check FAILED at entry ${q.data.chain.brokenAt ?? "?"}.`} The log is append-only and hash-chained; entries can't be edited or deleted through the app.</p> : null}
      <div className="field" style={{ maxWidth: 320 }}><label htmlFor="af">Filter by action (e.g. user.suspend)</label><input id="af" className="input" value={action} onChange={(e: InputEv) => setAction(e.target.value)} /></div>
      {q.loading && !q.data ? <Skeleton lines={3} /> : q.error ? <ErrorState message={q.error} onRetry={q.reload} /> : (
        <div className="table-wrap"><table className="table"><thead><tr><th>#</th><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail</th></tr></thead><tbody>
          {rows.map((r) => <tr key={r.seq}><td>{r.seq}</td><td title={r.at}>{timeAgo(r.at)}</td><td>{r.actor}</td><td><b>{r.action}</b></td><td>{r.targetType ?? ""} {r.targetId?.slice(0, 8) ?? ""}</td><td><code className="mono">{r.detail ? JSON.stringify(r.detail).slice(0, 140) : ""}</code></td></tr>)}</tbody></table></div>)}
      {next ? <Button onClick={() => { void A.audit(next, action || undefined).then((r) => { setMore((m) => [...m, ...r.items]); setNext(r.next); }); }}>Older entries</Button> : null}
      <Panel title="Recent security events">{(ev.data ?? []).slice(0, 25).map((e) => <div className="list-row" key={e.id}><span className="grow"><b>{e.kind}</b><span className="muted">{timeAgo(e.at)} · {e.ip ?? "—"} · {e.userId?.slice(0, 8) ?? "anonymous"}</span></span></div>)}</Panel>
    </>
  );
}

/* ─── site audit ─── */
const STATUS_TONE: Record<string, "good" | "bad" | "warn" | undefined> = { pass: "good", fail: "bad", manual: "warn", unsupported: "warn", error: "bad" };
function SiteAudit({ s }: { s: AdminSession }) {
  const hist = useAsync(() => A.scans(), []); const [id, setId] = useState<string | null>(null); const [running, setRunning] = useState(false); const [filter, setFilter] = useState("all");
  const latest = id ?? hist.data?.[0]?.id ?? null;
  const scan = useAsync<ScanFull | null>(() => (latest ? A.scan(latest) : Promise.resolve(null)), [latest]);
  async function run() { setRunning(true); try { const r = await ElevCtx.run(() => A.runScan()); setId(r.id); hist.reload(); ui.toast("Scan finished", "good"); } catch (e) { ui.toast(msg(e), "bad"); } finally { setRunning(false); } }
  const sc = scan.data; const cats = sc ? [...new Set(sc.findings.map((f) => f.category))] : [];
  const shown = (sc?.findings ?? []).filter((f) => filter === "all" || f.status === filter || f.category === filter);
  return (
    <>
      <h1>Site audit</h1>
      <p className="hint">Runs real checks against this application only: cookies, headers, sessions, rate limits, authorization probes, database constraints, configuration. It cannot prove the site is secure. Items it can't verify here are listed as “manual” or “unsupported”, never as passed.</p>
      {s.permissions.includes("scans.run") ? <div className="row"><Button variant="primary" busy={running} onClick={() => { void run(); }}>Run audit now</Button></div> : null}
      {scan.loading ? <Skeleton lines={3} /> : !sc ? <Empty title="No scans yet" hint="Run the audit to produce the first report." /> : (
        <>
          <div className="kpis">{(["pass", "fail", "manual", "unsupported", "error"] as const).map((k) => <button key={k} type="button" className="kpi" aria-pressed={filter === k} onClick={() => setFilter(filter === k ? "all" : k)}><b>{sc.summary[k]}</b><span>{k}</span></button>)}</div>
          <p className="muted">Scan {new Date(sc.started_at).toLocaleString()} · {sc.summary.disclaimer}</p>
          <div className="chips" role="group" aria-label="Filter by category">{["all", ...cats].map((c) => <button key={c} type="button" className="chip" aria-pressed={filter === c} onClick={() => setFilter(c)}>{c}</button>)}</div>
          {shown.map((f: Finding) => <section className="panel" key={f.checkId}><div className="row wrap"><Pill tone={STATUS_TONE[f.status]}>{f.status}</Pill><b>{f.name}</b><span className="muted">{f.category} · {f.severity} · {f.component}</span></div><p>{f.evidence}</p>{f.status !== "pass" ? <p className="hint">{f.remediation}</p> : null}</section>)}
          {shown.length === 0 ? <Empty title="Nothing in this filter" /> : null}
          <Panel title="Scan history">{(hist.data ?? []).map((h) => <div className="list-row" key={h.id}><button type="button" className="linkish" onClick={() => setId(h.id)}>{new Date(h.started_at).toLocaleString()}</button><span className="muted">{h.summary.fail} failed · {h.summary.pass} passed</span></div>)}</Panel>
        </>)}
    </>
  );
}

/* ─── operations ─── */
function Ops({ s }: { s: AdminSession }) {
  const q = useAsync(() => A.ops(), []); const [busy, setBusy] = useState("");
  if (q.loading) return <Skeleton lines={3} />; if (q.error || !q.data) return <ErrorState message={q.error ?? "Couldn't load"} onRetry={q.reload} />;
  const o = q.data; const w = s.permissions.includes("settings.write");
  async function go(kind: "backup" | "maintenance") { setBusy(kind); try { await ElevCtx.run(() => (kind === "backup" ? A.backup() : A.maintenance())); ui.toast(kind === "backup" ? "Backup created" : "Maintenance finished", "good"); q.reload(); } catch (e) { ui.toast(msg(e), "bad"); } finally { setBusy(""); } }
  return (
    <>
      <h1>Operations</h1>
      <div className="kpis"><div className="kpi"><b>{o.realtimeConnections}</b><span>live connections</span></div><div className="kpi"><b>{o.schedulerRunning ? "on" : "off"}</b><span>background jobs</span></div><div className="kpi"><b>{o.mail.transport}</b><span>mail transport</span></div></div>
      {w ? <div className="row"><Button busy={busy === "backup"} onClick={() => { void go("backup"); }}>Back up database now</Button><Button busy={busy === "maintenance"} onClick={() => { void go("maintenance"); }}>Run maintenance</Button></div> : null}
      <Panel title="Integrations">{o.integrations.map((i) => <div className="list-row" key={i.key}><span className="grow" style={{ whiteSpace: "normal" }}><b>{i.label}</b><span className="muted">{i.note}</span></span><Pill tone="warn">{i.status}</Pill></div>)}</Panel>
      <Panel title="Backups">{o.backups.length === 0 ? <p className="muted">No backups yet. Backups are stored on the server's disk. Copy them off-machine for real protection.</p> : o.backups.map((b) => <div className="list-row" key={b.file}><span className="grow"><b>{b.file}</b><span className="muted">{fmtBytes(b.bytes)} · {timeAgo(b.at)}</span></span></div>)}</Panel>
      <Panel title="Recent jobs">{o.jobs.length === 0 ? <p className="muted">No jobs have run.</p> : o.jobs.map((j, i) => <div className="list-row" key={i}><span className="grow" style={{ whiteSpace: "normal" }}><b>{j.kind}</b><span className="muted">{j.status} · {timeAgo(j.startedAt)}{j.lastError ? ` · ${j.lastError}` : ""}</span></span></div>)}</Panel>
    </>
  );
}
