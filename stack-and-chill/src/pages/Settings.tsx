import { useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import { useMe } from "../data/session";
import { ACCENTS, THEMES, ui, useUi, type Accent } from "../lib/store";
import { Avatar } from "../components/Avatar";
import { Button, Icon, Link, PasswordInput, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import type { InputEv } from "../lib/dom";
import { navigate } from "../lib/router";
import { useEffect } from "react";
import { LOCALES, getLocale, setLocale, type Locale } from "../lib/i18n";
import { canPromptInstall, disablePush, enablePush, isIos, isStandalone, onInstallChange, promptInstall, pushEnabled, pushSupported } from "../lib/pwa";

const SWATCH: Record<Accent, string> = { indigo: "#4f46e5", teal: "#0f766e", rose: "#be123c", amber: "#b45309", green: "#15803d" };
const PREF_LABEL: Record<string, string> = { follow: "New followers", reaction: "Reactions", comment: "Comments and replies", mention: "Mentions", message: "Messages", community: "Community activity" };
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);

export function SettingsPage() {
  const me = useMe();
  return (
    <>
      <h1 className="page-title">{t("Settings")}</h1>
      <div style={{ padding: "0 var(--s-4)", display: "grid", gap: "var(--s-3)" }}>
        <ProfileSection />
        <AppearanceSection />
        <DeviceSection />
        <NotificationSection />
        <SecuritySection />
        <PrivacySection />
        <ModerationSection />
        <section className="panel"><h2 className="section-title">{t("Account")}</h2>
          <p className="muted">Signed in as {me?.email ?? "your account"}{me?.emailVerified ? "" : " (e-mail not verified)"}.</p>
          <div className="row"><Button onClick={() => { void api.logout().then(() => navigate("/")); }}>{t("Sign out")}</Button>{me?.isAdmin ? <Link to="/admin" className="btn btn-tinted">Open admin console</Link> : null}</div>
        </section>
      </div>
    </>
  );
}

function DeviceSection() {
  const [, tick] = useState(0); const [on, setOn] = useState(false); const [busy, setBusy] = useState(false);
  useEffect(() => onInstallChange(() => tick((n) => n + 1)), []);
  useEffect(() => { void pushEnabled().then(setOn); }, []);
  const standalone = isStandalone();
  async function toggle() {
    setBusy(true);
    try {
      if (on) { await disablePush(); setOn(false); ui.toast("Notifications are off on this device", "good"); }
      else { const r = await enablePush(); if (r === "ok") { setOn(true); ui.toast("Notifications are on for this device", "good"); } else ui.toast(r === "denied" ? "Your browser blocked notifications. Allow them in the site settings and try again." : "This browser can't receive push notifications.", "bad"); }
    } catch (e) { ui.toast(err(e, "Couldn't change notifications."), "bad"); } finally { setBusy(false); }
  }
  return (
    <section className="panel" aria-labelledby="dv"><h2 id="dv" className="section-title">{t("This device")}</h2>
      <h3 className="section-title">{t("Install the app")}</h3>
      {standalone ? <p className="muted">You're using the installed app.</p>
        : canPromptInstall() ? <><p className="muted">Add it to your home screen or desktop for a full-screen app with its own icon.</p><Button variant="primary" onClick={() => { void promptInstall(); }}>Install</Button></>
        : isIos() ? <p className="muted">On iPhone or iPad: tap the Share button in Safari, then “Add to Home Screen”. Notifications on iOS only work for the installed app (iOS 16.4 or later).</p>
        : <p className="muted">Open your browser menu and choose “Install app” or “Add to Home screen”. If it isn't offered, this browser doesn't support installing, or the site isn't served over HTTPS.</p>}
      <h3 className="section-title" style={{ marginTop: "var(--s-4)" }}>{t("Push notifications")}</h3>
      {pushSupported() ? <><p className="muted">Get a notification for messages and activity when the app isn't open. The alert shows who it's from. Message text never travels through the push service.</p>
        <Button variant={on ? "tinted" : "primary"} busy={busy} onClick={() => { void toggle(); }}>{on ? t("Turn off on this device") : t("Turn on for this device")}</Button></>
        : <p className="muted">Push notifications aren't available here. They need a browser that supports them and a secure (HTTPS) connection.</p>}
    </section>
  );
}

function ProfileSection() {
  const q = useAsync(() => api.getMyProfile(), []);
  const [f, setF] = useState<null | { displayName: string; bio: string; location: string; experience: string; skills: string; languages: string; technologies: string; interests: string; learning: string; link: string }>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const u = q.data;
  if (q.loading) return <section className="panel"><Skeleton lines={3} /></section>;
  if (!u) return <section className="panel"><p className="hint bad">{q.error ?? "Couldn't load your profile."}</p></section>;
  const v = f ?? { displayName: u.displayName, bio: u.bio, location: u.location, experience: u.experience, skills: u.skills.join(", "), languages: u.languages.join(", "), technologies: u.technologies.join(", "), interests: u.interests.join(", "), learning: u.learning.join(", "), link: u.links[0]?.url ?? "" };
  const set = (p: Partial<typeof v>) => setF({ ...v, ...p });
  async function save() {
    setBusy(true); setMsg(null);
    try {
      await api.updateProfile({ displayName: v.displayName, bio: v.bio, location: v.location, experience: v.experience, skills: list(v.skills), languages: list(v.languages), technologies: list(v.technologies), interests: list(v.interests), learning: list(v.learning), links: v.link.trim() ? [{ label: "Website", url: v.link.trim() }] : [] } as Parameters<typeof api.updateProfile>[0]);
      ui.toast("Profile saved", "good"); q.reload(); setF(null);
    } catch (e) { setMsg(err(e, "Couldn't save")); } finally { setBusy(false); }
  }
  const field = (id: string, label: string, key: keyof typeof v, hint?: string, max?: number) => (
    <div className="field"><label htmlFor={id}>{label}</label><input id={id} className="input" value={v[key]} maxLength={max} onChange={(e: InputEv) => set({ [key]: e.target.value } as Partial<typeof v>)} />{hint ? <span className="hint">{hint}</span> : null}</div>
  );
  return (
    <section className="panel" aria-labelledby="pf"><h2 id="pf" className="section-title">Profile</h2>
      <div className="row"><Avatar cfg={u.avatar} size={56} /><div><b>@{u.techName}</b><br /><Link to="/avatar" className="muted">Edit avatar</Link></div></div>
      <div className="stack-form" style={{ marginTop: "var(--s-3)" }}>
        {field("pf-name", "Display name", "displayName", undefined, 50)}
        <div className="field"><label htmlFor="pf-bio">Bio</label><textarea id="pf-bio" className="textarea" rows={3} maxLength={280} value={v.bio} onChange={(e: InputEv) => set({ bio: e.target.value })} /><span className="hint">{280 - v.bio.length} left</span></div>
        {field("pf-loc", "Location", "location", undefined, 60)}
        <div className="field"><label htmlFor="pf-exp">Experience</label><select id="pf-exp" className="select" value={v.experience} onChange={(e: InputEv) => set({ experience: e.target.value })}>{[["", "Prefer not to say"], ["student", "Student"], ["junior", "Junior"], ["mid", "Mid-level"], ["senior", "Senior"], ["lead", "Lead / staff"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        {field("pf-sk", "Skills", "skills", "Separate with commas.")}
        {field("pf-lang", "Languages", "languages")}
        {field("pf-tech", "Technologies", "technologies")}
        {field("pf-int", "Interests", "interests")}
        {field("pf-learn", "Learning now", "learning")}
        {field("pf-link", "Website or repository link", "link", "Only http(s) links are shown.")}
        {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
        <div className="row"><Button variant="primary" onClick={() => { void save(); }} busy={busy} disabled={!f}>{t("Save profile")}</Button></div>
      </div>
    </section>
  );
}

function LanguagePicker() {
  const cur = getLocale();
  return (
    <div className="field"><label htmlFor="lang">{t("Language")}</label>
      <select id="lang" className="select" value={cur} onChange={(e: InputEv) => setLocale(e.target.value as Locale)}>{LOCALES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select>
      <span className="hint">Saved on this device. Menus, titles and sign-in are translated; other text appears in English for now.</span></div>
  );
}

function AppearanceSection() {
  const { theme, accent } = useUi();
  return (
    <section className="panel" aria-labelledby="th"><h2 id="th" className="section-title">{t("Appearance")}</h2>
      <div className="seg" role="group" aria-label="Theme">{THEMES.map((t) => <button key={t} type="button" aria-pressed={theme === t} onClick={() => ui.setTheme(t)}>{t === "system" ? "System" : t === "light" ? "Light" : "Dark"}</button>)}</div>
      <LanguagePicker />
      <h3 className="section-title" style={{ marginTop: "var(--s-4)" }}>{t("Accent")}</h3>
      <div className="theme-grid">{ACCENTS.map((a) => <button key={a} type="button" className="accent-dot" aria-label={a} aria-pressed={accent === a} style={{ background: SWATCH[a], color: SWATCH[a] }} onClick={() => ui.setAccent(a)}>{accent === a ? <Icon name="check" size={16} /> : null}</button>)}</div>
      <p className="hint" style={{ marginTop: "var(--s-3)" }}>These are saved on this device. Animations follow your device's reduced-motion setting.</p>
    </section>
  );
}

function NotificationSection() {
  const q = useAsync(() => api.getNotificationPrefs(), []);
  const prefs = q.data;
  async function toggle(k: string) {
    if (!prefs) return;
    const next = { ...prefs, [k]: !prefs[k] }; q.set(next);
    try { await api.setNotificationPrefs({ [k]: next[k] ?? false }); } catch (e) { q.set(prefs); ui.toast(err(e, "Couldn't save"), "bad"); }
  }
  return (
    <section className="panel" aria-labelledby="nt"><h2 id="nt" className="section-title">{t("Notifications")}</h2>
      {!prefs ? <Skeleton lines={2} /> : Object.keys(prefs).map((k) => (
        <label className="list-row" key={k} style={{ cursor: "pointer" }}><span className="grow"><b>{PREF_LABEL[k] ?? k}</b></span><input type="checkbox" role="switch" checked={!!prefs[k]} onChange={() => { void toggle(k); }} style={{ width: 24, height: 24 }} /></label>
      ))}
      <p className="hint">Moderation notices about your account can't be turned off.</p>
    </section>
  );
}

function SecuritySection() {
  const sessions = useAsync(() => api.listSessions(), []);
  const [cur, setCur] = useState(""); const [next, setNext] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  async function change() {
    setBusy(true); setMsg(null);
    try { await api.changePassword(cur, next); setCur(""); setNext(""); ui.toast("Password changed. Other devices were signed out.", "good"); sessions.reload(); } catch (e) { setMsg(err(e, "Couldn't change password")); } finally { setBusy(false); }
  }
  return (
    <section className="panel" aria-labelledby="sc"><h2 id="sc" className="section-title">{t("Security")}</h2>
      <div className="stack-form">
        <div className="field"><label htmlFor="pw-cur">Current password</label><PasswordInput id="pw-cur" autoComplete="current-password" value={cur} onChange={(e: InputEv) => setCur(e.target.value)} /></div>
        <div className="field"><label htmlFor="pw-new">New password</label><PasswordInput id="pw-new" autoComplete="new-password" value={next} onChange={(e: InputEv) => setNext(e.target.value)} /><span className="hint">At least 10 characters. A few random words works well.</span></div>
        {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
        <div className="row"><Button onClick={() => { void change(); }} busy={busy} disabled={!cur || !next}>Change password</Button></div>
      </div>
      <h3 className="section-title" style={{ marginTop: "var(--s-4)" }}>Signed-in devices</h3>
      {sessions.loading ? <Skeleton lines={1} /> : (sessions.data ?? []).map((s) => (
        <div className="list-row" key={s.id}><span className="grow"><b>{s.current ? "This device" : (s.userAgent ?? "Unknown device").slice(0, 48)}</b><span className="muted">Active {timeAgo(s.lastSeenAt)}</span></span>
          {s.current ? null : <Button size="sm" onClick={() => { void api.revokeSession(s.id).then(sessions.reload, (e: unknown) => ui.toast(err(e, "Couldn't sign out that device"), "bad")); }}>Sign out</Button>}</div>
      ))}
      {(sessions.data ?? []).length > 1 ? <div className="row" style={{ marginTop: "var(--s-2)" }}><Button size="sm" onClick={() => { void api.revokeOtherSessions().then(() => { ui.toast("Signed out other devices", "good"); sessions.reload(); }); }}>Sign out all other devices</Button></div> : null}
      <p className="hint">Two-factor sign-in isn't available yet.</p>
    </section>
  );
}

function PrivacySection() {
  const blocked = useAsync(() => api.listBlocked(), []);
  const me = useMe();
  const [pw, setPw] = useState(""); const [confirm, setConfirm] = useState(false);
  async function exportData() {
    try {
      const data = await api.exportMyData();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = "stackchill-export.json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) { ui.toast(err(e, "Couldn't export"), "bad"); }
  }
  return (
    <section className="panel" aria-labelledby="pv"><h2 id="pv" className="section-title">{t("Privacy and data")}</h2>
      <h3 className="section-title">Blocked people</h3>
      {blocked.loading ? <Skeleton lines={1} /> : (blocked.data ?? []).length === 0 ? <p className="muted">You haven't blocked anyone.</p> : (blocked.data ?? []).map((u) => (
        <div className="list-row" key={u.id}><Avatar cfg={u.avatar} size={36} /><span className="grow"><b>{u.displayName}</b><span className="muted">@{u.techName}</span></span><Button size="sm" onClick={() => { void api.setBlock(u.id, false).then(() => { blocked.reload(); ui.bumpPosts(); }); }}>Unblock</Button></div>
      ))}
      <h3 className="section-title" style={{ marginTop: "var(--s-4)" }}>Your data</h3>
      <div className="row"><Button onClick={() => { void exportData(); }}><Icon name="download" size={16} />Download my data</Button></div>
      <h3 className="section-title" style={{ marginTop: "var(--s-4)" }}>Delete account</h3>
      {me?.deletionPending ? <><p className="muted">Deletion is scheduled for {new Date(me.deletionPending).toLocaleDateString()}. Your profile is hidden until then.</p><Button onClick={() => { void api.cancelDeletion().then(() => api.loadSession()); }}>Cancel deletion</Button></>
        : !confirm ? <Button onClick={() => setConfirm(true)}>Delete my account…</Button>
        : <div className="stack-form"><p className="hint">Your account is hidden immediately and permanently erased after a grace period. Enter your password to confirm.</p>
          <div className="field"><label htmlFor="del-pw">Password</label><PasswordInput id="del-pw" autoComplete="current-password" value={pw} onChange={(e: InputEv) => setPw(e.target.value)} /></div>
          <div className="row"><Button onClick={() => { setConfirm(false); setPw(""); }}>Cancel</Button><Button variant="primary" disabled={!pw} onClick={() => { void api.requestDeletion(pw).then(() => api.loadSession(), (e: unknown) => ui.toast(err(e, "Couldn't schedule deletion"), "bad")); }}>Delete account</Button></div></div>}
    </section>
  );
}

function ModerationSection() {
  const q = useAsync(() => api.myModeration(), []);
  const [open, setOpen] = useState<string | null>(null); const [text, setText] = useState("");
  const items = q.data ?? [];
  if (!q.loading && items.length === 0) return null;
  return (
    <section className="panel" aria-labelledby="md"><h2 id="md" className="section-title">Moderation notices</h2>
      {items.map((m) => (
        <div key={m.id} className="list-row" style={{ alignItems: "flex-start" }}>
          <span className="grow" style={{ whiteSpace: "normal" }}><b>{m.action.replace("_", " ")}</b><span className="muted" style={{ display: "block" }}>{m.reason} · {timeAgo(m.at)}</span>
            {m.appeal ? <span className="muted">Appeal: {m.appeal}</span> : open === m.id ? (
              <span className="stack-form"><label className="sr" htmlFor={`ap-${m.id}`}>Appeal message</label><textarea id={`ap-${m.id}`} className="textarea" rows={3} minLength={10} maxLength={1000} value={text} onChange={(e: InputEv) => setText(e.target.value)} />
                <span className="row"><Button size="sm" variant="primary" disabled={text.trim().length < 10} onClick={() => { void api.fileAppeal(m.id, text).then(() => { ui.toast("Appeal sent", "good"); setOpen(null); setText(""); q.reload(); }, (e: unknown) => ui.toast(err(e, "Couldn't send appeal"), "bad")); }}>Send appeal</Button><Button size="sm" onClick={() => setOpen(null)}>Cancel</Button></span></span>
            ) : <Button size="sm" onClick={() => setOpen(m.id)}>Appeal</Button>}</span>
        </div>
      ))}
    </section>
  );
}
