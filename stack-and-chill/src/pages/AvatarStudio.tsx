import { useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import type { AvatarConfig, Presentation } from "../data/types";
import { Avatar } from "../components/Avatar";
import { Button, Icon, IconButton } from "../components/ui";
import { CATEGORIES, defaultsFor, randomAvatar, sanitizeAvatar, type PartKey } from "../lib/avatarParts";
import { ui } from "../lib/store";
import { useMe } from "../data/session";
import { useAsync } from "../lib/hooks";

const PRES: { id: Presentation; label: string }[] = [{ id: "masculine", label: "Male" }, { id: "feminine", label: "Female" }, { id: "neutral", label: "Neutral" }];

export function AvatarStudio() {
  const me = useMe();
  const server = useAsync(() => api.getAvatar(), []);
  const saved = useRef<AvatarConfig>(defaultsFor("neutral"));
  const [past, setPast] = useState<AvatarConfig[]>([]);
  const [cur, setCur] = useState<AvatarConfig>(saved.current);
  useEffect(() => { if (server.data) { saved.current = server.data; setCur(server.data); setPast([]); setFuture([]); } }, [server.data]);
  void me;
  const [future, setFuture] = useState<AvatarConfig[]>([]);
  const [mood, setMood] = useState<"neutral" | "happy" | "celebrate">("neutral");
  const [zoom, setZoom] = useState(1);
  const presetQ = useAsync(() => api.listAvatarPresets(), []);
  const presets = presetQ.data ?? [];
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(cur) !== JSON.stringify(saved.current);

  const commit = (next: AvatarConfig) => { setPast((p) => [...p.slice(-30), cur]); setFuture([]); setCur(next); };
  const undo = () => { const prev = past[past.length - 1]; if (!prev) return; setPast(past.slice(0, -1)); setFuture([cur, ...future]); setCur(prev); };
  const redo = () => { const nx = future[0]; if (!nx) return; setFuture(future.slice(1)); setPast([...past, cur]); setCur(nx); };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save() {
    setBusy(true);
    try { const s = await api.saveAvatar(cur); saved.current = s; ui.bumpPosts(); setCur(s); setPast([]); setFuture([]); setMood("celebrate"); setTimeout(() => setMood("neutral"), 900); ui.toast("Avatar saved", "good"); ui.bumpPosts(); }
    catch { ui.toast("Couldn't save your avatar.", "bad", { label: "Retry", run: () => { void save(); } }); } finally { setBusy(false); }
  }
  const fileRef = useRef<HTMLInputElement>(null);
  async function uploadPhoto(f: File) {
    setBusy(true);
    try { const s = await api.uploadAvatarPhoto(f); saved.current = { ...saved.current, photo: s.photo }; setCur((c) => ({ ...c, photo: s.photo })); ui.bumpPosts(); ui.toast("Profile photo updated", "good"); }
    catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't upload that photo.", "bad"); } finally { setBusy(false); }
  }
  async function removePhoto() {
    setBusy(true);
    try { await api.removeAvatarPhoto(); const { photo: _p, ...rest } = saved.current; saved.current = rest; setCur((c) => { const { photo: _q, ...r2 } = c; return r2; }); ui.bumpPosts(); ui.toast("Back to your drawn avatar", "good"); }
    catch { ui.toast("Couldn't remove the photo.", "bad"); } finally { setBusy(false); }
  }
  const pick = (k: PartKey, i: number) => { if (cur[k] !== i) commit({ ...cur, [k]: i }); };

  return (
    <>
      <h1 className="page-title">{t("Avatar studio")}</h1>
      <div className="studio">
        <div>
          <div className="stage">
            <div className="stage-av" style={{ transform: `scale(${zoom})` }}><Avatar cfg={cur} size={200} animate mood={mood} /></div>
          </div>
          <div className="photo-row">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e: { target: HTMLInputElement }) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadPhoto(f); }} />
            <Button variant="tinted" onClick={() => fileRef.current?.click()} disabled={busy}>{cur.photo ? "Replace photo" : "Upload your own photo"}</Button>
            {cur.photo ? <Button variant="ghost" onClick={() => void removePhoto()} disabled={busy}>Use drawn avatar</Button> : null}
          </div>
          <div className="stage-tools" role="toolbar" aria-label="Preview tools">
            <IconButton name="undo" label="Undo" onClick={undo} active={false} />
            <IconButton name="redo" label="Redo" onClick={redo} />
            <IconButton name="dice" label="Randomize" onClick={() => commit(randomAvatar())} />
            <IconButton name="reset" label="Reset to default for this presentation" onClick={() => commit(defaultsFor(cur.presentation))} />
            <IconButton name="star" label="Save as favorite preset" onClick={() => { const name = `Look ${presets.length + 1}`; api.addAvatarPreset(name, cur).then(() => { presetQ.reload(); ui.toast("Preset saved to your account", "good"); }, (e: unknown) => ui.toast(e instanceof Error ? e.message : "Couldn't save the preset", "bad")); }} />
          </div>
          <div className="row wrap" style={{ justifyContent: "center", marginTop: "var(--s-3)" }}>
            <span className="label" id="pose-l">Expression</span>
            <div className="seg" role="group" aria-labelledby="pose-l">{(["neutral", "happy", "celebrate"] as const).map((m) => <button key={m} type="button" aria-pressed={mood === m} onClick={() => { setMood(m); if (m === "celebrate") setTimeout(() => setMood("neutral"), 900); }}>{m === "neutral" ? "Calm" : m === "happy" ? "Happy" : "Cheer"}</button>)}</div>
          </div>
          <div className="field" style={{ marginTop: "var(--s-3)" }}><label htmlFor="zoom">Zoom</label><input id="zoom" type="range" min="0.8" max="1.4" step="0.05" value={zoom} onChange={(e: { target: { value: string } }) => setZoom(Number(e.target.value))} /></div>
          <div className="row" style={{ marginTop: "var(--s-4)" }}>
            <Button variant="primary" onClick={save} busy={busy} disabled={!dirty}>Save changes</Button>
            <Button onClick={() => { setCur(saved.current); setPast([]); setFuture([]); }} disabled={!dirty}>Cancel</Button>
          </div>
          {dirty ? <p className="hint" style={{ marginTop: "var(--s-2)" }}>You have unsaved changes.</p> : null}
        </div>

        <div className="studio-groups">
          <section aria-labelledby="pres-h"><h2 id="pres-h" className="section-title">Starting point</h2>
            <div className="opts" role="radiogroup" aria-label="Presentation">{PRES.map((p) => <button key={p.id} type="button" role="radio" aria-checked={cur.presentation === p.id} className="opt" onClick={() => commit(defaultsFor(p.id))}>{p.label}</button>)}</div>
            <p className="hint" style={{ marginTop: "var(--s-2)" }}>This only picks a starting look. Every option below stays available whichever you choose.</p>
          </section>
          {presets.length ? <section aria-labelledby="fav-h"><h2 id="fav-h" className="section-title">Favorites</h2>
            <div className="row wrap">{presets.map((p) => <span className="row" key={p.id} style={{ gap: 0 }}><button type="button" className="icon-btn" aria-label={`Apply preset ${p.name}`} onClick={() => commit(sanitizeAvatar(p.config))}><Avatar cfg={p.config} size={44} /></button><IconButton name="close" label={`Remove preset ${p.name}`} size={14} onClick={() => { void api.deleteAvatarPreset(p.id).then(() => presetQ.reload(), () => ui.toast("Couldn't remove the preset", "bad")); }} /></span>)}</div></section> : null}
          {CATEGORIES.map((c) => (
            <section key={c.key} aria-labelledby={`h-${c.key}`}>
              <h2 id={`h-${c.key}`} className="section-title">{c.label}</h2>
              <div className="opts" role="radiogroup" aria-label={c.label}>
                {c.options.map((o, i) => c.swatch
                  ? <button key={o.id} type="button" role="radio" aria-checked={cur[c.key] === i} aria-label={o.label} title={o.label} className="swatch" style={{ background: o.color }} onClick={() => pick(c.key, i)}>{cur[c.key] === i ? <Icon name="check" size={16} /> : null}</button>
                  : <button key={o.id} type="button" role="radio" aria-checked={cur[c.key] === i} className="opt" onClick={() => pick(c.key, i)}>{o.label}</button>)}
              </div>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
