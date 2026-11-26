import { useEffect, useRef, useState } from "react";
import * as api from "../data/api";
import { useMe, useSession } from "../data/session";
import type { AvatarConfig, Presentation, User } from "../data/types";
import { Avatar } from "../components/Avatar";
import { FollowButton } from "../components/FollowButton";
import { Button, Icon, Toasts } from "../components/ui";
import { validateTechName as localCheck } from "../lib/techName";
import { CATEGORIES, defaultsFor, randomAvatar } from "../lib/avatarParts";
import { useAsync, useDebounced } from "../lib/hooks";
import { navigate } from "../lib/router";
import type { InputEv } from "../lib/dom";

const STEPS = ["Tech Name", "Avatar", "About you", "Skills", "Interests", "People", "Communities", "Finish"] as const;
const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Shown after sign-up until the Tech Name is claimed and the 8 steps are finished (or skipped). Every step persists to the server. */
export function Onboarding() {
  const me = useMe();
  const { config } = useSession();
  const [step, setStep] = useState(() => (me?.techName ? Math.min(Math.max(me.onboardingStep, 1), 7) : 0));
  const go = (n: number) => { setStep(n); if (me?.techName && n > 0) void api.setOnboarding(n).catch(() => undefined); window.scrollTo(0, 0); };
  const next = () => go(Math.min(7, step + 1));
  const finish = async () => { try { await api.setOnboarding(8, true); await api.loadSession(); navigate("/", { replace: true }); } catch (e) { alert(err(e, "Couldn't finish")); } };
  void config;
  return (
    <div className="auth">
      <main className="auth-card wide" id="main" tabIndex={-1}>
        <div className="brand auth-brand"><span className="brand-mark"><Icon name="code" size={16} /></span><span>Stack & Chill</span></div>
        <ol className="steps" aria-label="Setup progress">{STEPS.map((s, i) => <li key={s} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : i === step ? "now" : ""}><span className="sr">{s}</span></li>)}</ol>
        <p className="hint" aria-live="polite">Step {step + 1} of {STEPS.length}: {STEPS[step]}</p>
        {step === 0 ? <TechNameStep onDone={() => go(1)} /> : null}
        {step === 1 ? <AvatarStep onNext={next} /> : null}
        {step === 2 ? <AboutStep onNext={next} /> : null}
        {step === 3 ? <TagsStep kind="skills" title="What are you good at?" hint="Skills, languages and technologies appear on your profile and help others find you." onNext={next} /> : null}
        {step === 4 ? <TagsStep kind="interests" title="What are you into or learning?" hint="Interests and what you're learning shape your suggestions." onNext={next} /> : null}
        {step === 5 ? <PeopleStep onNext={next} /> : null}
        {step === 6 ? <CommunitiesStep onNext={next} /> : null}
        {step === 7 ? <div className="stack-form"><h1>You're all set</h1><p className="muted">You can change anything later in Settings.</p><Button variant="primary" onClick={() => { void finish(); }}>Enter Stack & Chill</Button></div> : null}
        {step > 0 && step < 7 ? <div className="auth-links"><button type="button" className="linkish" onClick={next}>Skip this step</button>{step > 1 ? <button type="button" className="linkish" onClick={() => go(step - 1)}>Back</button> : null}</div> : null}
      </main>
      <Toasts />
    </div>
  );
}

function TechNameStep({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState("");
  const term = useDebounced(v, 300);
  const [state, setState] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const local = v ? localCheck(v) : null;
  useEffect(() => {
    if (!term) { setState(null); return; }
    const c = new AbortController();
    api.checkTechName(term, c.signal).then(setState, () => undefined);
    return () => c.abort();
  }, [term]);
  const good = !!v && local?.valid === true && state?.ok === true && term === v;
  async function claim() { setBusy(true); setMsg(null); try { await api.claimTechName(v); onDone(); } catch (e) { setMsg(err(e, "Couldn't claim that name")); } finally { setBusy(false); } }
  return (
    <form className="stack-form" onSubmit={(e: InputEv) => { e.preventDefault(); if (good) void claim(); }}>
      <h1>Choose your Tech Name</h1>
      <p className="muted">Your unique handle across Stack & Chill. 3–20 letters, numbers or underscores, starting with a letter.</p>
      <div className="field"><label htmlFor="tn">Tech Name</label>
        <div className="row"><span aria-hidden="true" className="muted">@</span><input id="tn" className="input" value={v} maxLength={24} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e: InputEv) => setV(e.target.value)} aria-describedby="tn-h" /></div>
        <span id="tn-h" className={`hint ${v && (local?.valid === false || state?.ok === false) ? "bad" : good ? "good" : ""}`} role="status">
          {!v ? "Pick something memorable." : local?.valid === false ? local.reason : term !== v || state === null ? "Checking…" : state.ok ? "Available" : state.reason}</span></div>
      {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
      <Button type="submit" variant="primary" disabled={!good} busy={busy}>Claim @{v || "name"}</Button>
      <p className="hint">You can change it later, no more than once every 30 days. Your old name is held for a while so nobody can impersonate you.</p>
    </form>
  );
}

function AvatarStep({ onNext }: { onNext: () => void }) {
  const srv = useAsync(() => api.getAvatar(), []);
  const [cfg, setCfg] = useState<AvatarConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = cfg ?? srv.data ?? defaultsFor("neutral");
  const PRES: { id: Presentation; label: string }[] = [{ id: "masculine", label: "Male" }, { id: "feminine", label: "Female" }, { id: "neutral", label: "Neutral" }];
  async function save() { setBusy(true); try { await api.saveAvatar(cur); onNext(); } catch (e) { alert(err(e, "Couldn't save")); } finally { setBusy(false); } }
  return (
    <div className="stack-form">
      <h1>Build your avatar</h1>
      <div className="stage" style={{ minHeight: 0 }}><Avatar cfg={cur} size={160} animate /></div>
      <div className="opts" role="radiogroup" aria-label="Starting point">{PRES.map((p) => <button key={p.id} type="button" role="radio" aria-checked={cur.presentation === p.id} className="opt" onClick={() => setCfg(defaultsFor(p.id))}>{p.label}</button>)}</div>
      <div className="row"><Button onClick={() => setCfg(randomAvatar())}>Randomize</Button><Button onClick={() => setCfg(defaultsFor(cur.presentation))}>Reset</Button></div>
      <p className="hint">{CATEGORIES.length} customization groups are in the full Avatar studio. You can refine everything there anytime.</p>
      <Button variant="primary" onClick={() => { void save(); }} busy={busy}>Save and continue</Button>
    </div>
  );
}

function AboutStep({ onNext }: { onNext: () => void }) {
  const [name, setName] = useState(""); const [bio, setBio] = useState(""); const [loc, setLoc] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  const seeded = useRef(false);
  const q = useAsync(() => api.getMyProfile(), []);
  useEffect(() => { if (q.data && !seeded.current) { seeded.current = true; setName(q.data.displayName); setBio(q.data.bio); setLoc(q.data.location); } }, [q.data]);
  async function save() { setBusy(true); setMsg(null); try { await api.updateProfile({ displayName: name, bio, location: loc }); onNext(); } catch (e) { setMsg(err(e, "Couldn't save")); } finally { setBusy(false); } }
  return (
    <div className="stack-form">
      <h1>Tell people about you</h1>
      <div className="field"><label htmlFor="ob-name">Display name</label><input id="ob-name" className="input" maxLength={50} value={name} onChange={(e: InputEv) => setName(e.target.value)} /></div>
      <div className="field"><label htmlFor="ob-bio">Short bio</label><textarea id="ob-bio" className="textarea" rows={3} maxLength={280} value={bio} onChange={(e: InputEv) => setBio(e.target.value)} /></div>
      <div className="field"><label htmlFor="ob-loc">Location (optional)</label><input id="ob-loc" className="input" maxLength={60} value={loc} onChange={(e: InputEv) => setLoc(e.target.value)} /></div>
      {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
      <Button variant="primary" onClick={() => { void save(); }} busy={busy} disabled={!name.trim()}>Continue</Button>
    </div>
  );
}

function TagsStep({ kind, title, hint, onNext }: { kind: "skills" | "interests"; title: string; hint: string; onNext: () => void }) {
  const second = kind === "skills" ? "languages" : "learning";
  const [a, setA] = useState(""); const [b, setB] = useState(""); const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  async function save() { setBusy(true); setMsg(null); try { await api.updateProfile({ [kind]: list(a), [second]: list(b) } as Parameters<typeof api.updateProfile>[0]); onNext(); } catch (e) { setMsg(err(e, "Couldn't save")); } finally { setBusy(false); } }
  return (
    <div className="stack-form">
      <h1>{title}</h1><p className="muted">{hint}</p>
      <div className="field"><label htmlFor="ob-a">{kind === "skills" ? "Skills" : "Interests"}</label><input id="ob-a" className="input" placeholder={kind === "skills" ? "backend, devops, ui design" : "rust, open source, game dev"} value={a} onChange={(e: InputEv) => setA(e.target.value)} /><span className="hint">Separate with commas.</span></div>
      <div className="field"><label htmlFor="ob-b">{kind === "skills" ? "Programming languages" : "Learning now"}</label><input id="ob-b" className="input" value={b} onChange={(e: InputEv) => setB(e.target.value)} /></div>
      {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
      <Button variant="primary" onClick={() => { void save(); }} busy={busy}>Continue</Button>
    </div>
  );
}

function PeopleStep({ onNext }: { onNext: () => void }) {
  const q = useAsync(() => api.suggestUsers(), []);
  const users: User[] = q.data ?? [];
  return (
    <div className="stack-form">
      <h1>Follow a few people</h1>
      {q.loading ? <p className="muted">Looking for people…</p> : users.length === 0 ? <p className="muted">There's no one to suggest yet. Explore later to find people.</p> : users.map((u) => (
        <div className="list-row" key={u.id}><Avatar cfg={u.avatar} size={44} /><span className="grow"><b>{u.displayName}</b><span className="muted">@{u.techName}</span></span><FollowButton user={u} /></div>
      ))}
      <Button variant="primary" onClick={onNext}>Continue</Button>
    </div>
  );
}

function CommunitiesStep({ onNext }: { onNext: () => void }) {
  const q = useAsync(() => api.listCommunities(), []);
  const [joined, setJoined] = useState<Record<string, boolean>>({});
  const items = q.data?.items ?? [];
  async function toggle(slug: string, on: boolean) { setJoined((j) => ({ ...j, [slug]: on })); try { await api.joinCommunity(slug, on); } catch { setJoined((j) => ({ ...j, [slug]: !on })); } }
  return (
    <div className="stack-form">
      <h1>Join communities</h1>
      {q.loading ? <p className="muted">Loading…</p> : items.length === 0 ? <p className="muted">No communities exist yet. You can create the first one from Communities.</p> : items.map((c) => {
        const on = joined[c.slug] ?? c.joined;
        return <div className="list-row" key={c.id}><span className="grow"><b>{c.name}</b><span className="muted">{c.members} {c.members === 1 ? "member" : "members"}</span></span><Button size="sm" variant={on ? "plain" : "primary"} pressed={on} onClick={() => { void toggle(c.slug, !on); }}>{on ? "Joined" : "Join"}</Button></div>;
      })}
      <Button variant="primary" onClick={onNext}>Continue</Button>
    </div>
  );
}

