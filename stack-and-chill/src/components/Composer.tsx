import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../data/api";
import type { MemePanel, NewPostKind } from "./composerTypes";
import type { MediaItem } from "../data/types";
import { LIMITS, validateNewPost, cleanTags } from "../lib/postRules";
import { LANGUAGES, LANG_LABEL, detectLanguage } from "../lib/highlight";
import { extractTags } from "../lib/format";
import { svgDataUrl } from "../lib/download";
import { memeSvg } from "../lib/watermark";
import { ui, useUi } from "../lib/store";
import { Button, Sheet } from "./ui";
import { CodeBlock } from "./CodeBlock";
import { RichText } from "./RichText";
import type { InputEv } from "../lib/dom";

const KINDS: { id: NewPostKind; label: string }[] = [
  { id: "text", label: "Text" }, { id: "code", label: "Code" }, { id: "meme", label: "Meme" },
  { id: "project", label: "Project" }, { id: "question", label: "Question" }, { id: "link", label: "Link" },
];
const MOODS: MemePanel["mood"][] = ["calm", "smug", "panic", "tired"];

interface Draft {
  kind: NewPostKind; body: string; tags: string;
  code: { title: string; language: string; source: string; description: string; touchedLang: boolean };
  project: { name: string; summary: string; stack: string; repo: string };
  link: { url: string; title: string };
  panels: MemePanel[]; alt: string;
}
const blank = (): Draft => ({
  kind: "text", body: "", tags: "",
  code: { title: "", language: "typescript", source: "", description: "", touchedLang: false },
  project: { name: "", summary: "", stack: "", repo: "" }, link: { url: "", title: "" },
  panels: [{ caption: "", mood: "calm" }, { caption: "", mood: "panic" }], alt: "",
});

const isEmpty = (d: Draft) => !d.body && !d.code.source && !d.project.name && !d.link.url && d.panels.every((p) => !p.caption) && !d.alt;

export function toNewPost(d: Draft, mediaIds: string[] = []): api.NewPost {
  const tags = cleanTags([...d.tags.split(/[\s,]+/).filter(Boolean), ...extractTags(d.body)]);
  const base = { kind: d.kind, body: d.body, tags, ...(mediaIds.length ? { mediaIds } : {}) };
  if (d.kind === "code") return { ...base, code: { title: d.code.title, language: d.code.language, source: d.code.source, ...(d.code.description.trim() ? { description: d.code.description.trim() } : {}) } };
  if (d.kind === "project") return { ...base, project: { name: d.project.name, summary: d.project.summary, stack: d.project.stack.split(/[\s,]+/).filter(Boolean), ...(d.project.repo.trim() ? { repo: d.project.repo.trim() } : {}) } };
  if (d.kind === "link") return { ...base, link: { url: d.link.url.trim(), title: d.link.title.trim() } };
  if (d.kind === "meme") return { ...base, meme: { panels: d.panels.filter((p) => p.caption.trim()), alt: d.alt } };
  return base;
}

export function Composer() {
  const { composerOpen, composerKind } = useUi();
  return composerOpen ? <ComposerSheet initialKind={composerKind as NewPostKind} /> : null;
}

function ComposerSheet({ initialKind }: { initialKind: NewPostKind }) {
  const [d, setD] = useState<Draft>({ ...blank(), kind: initialKind });
  const [restored, setRestored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [media, setMedia] = useState<(MediaItem & { local?: string })[]>([]);
  const [uploading, setUploading] = useState<{ name: string; frac: number } | null>(null);
  const [pendingAlt, setPendingAlt] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const loaded = useRef<string | null>(null);
  const post = useMemo(() => toNewPost(d, media.map((m) => m.id)), [d, media]);
  const error = isEmpty(d) && media.length === 0 ? null : validateNewPost({ ...post, mediaCount: media.length } as Parameters<typeof validateNewPost>[0]);
  const patch = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));

  // Drafts live on the server (per post type), so they follow the person across devices. Nothing sensitive is kept in the browser.
  useEffect(() => {
    let live = true; loaded.current = null;
    api.getDraft(d.kind).then((r) => {
      if (!live) return;
      const payload = (r as { payload?: Partial<Draft> } | null)?.payload;
      if (payload && Object.keys(payload).length) { setD((x) => ({ ...blank(), ...payload, kind: x.kind })); setRestored(true); } else setRestored(false);
      loaded.current = d.kind;
    }, () => { loaded.current = d.kind; });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.kind]);
  useEffect(() => {
    if (loaded.current !== d.kind) return; // don't overwrite a stored draft before it has been loaded
    const t = setTimeout(() => { if (isEmpty(d)) void api.deleteDraft(d.kind).catch(() => undefined); else void api.saveDraft(d.kind, d).catch(() => undefined); }, 900);
    return () => clearTimeout(t);
  }, [d]);

  const [picked, setPicked] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => { if (picked) URL.revokeObjectURL(picked.url); }, [picked]);
  function choose(file: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    if (!/^image\//i.test(file.type) && file.type !== "") { setSubmitErr(file.type.startsWith("video/") ? "Video isn't supported. Choose a PNG, JPEG, WebP or GIF image." : "That isn't an image. Choose a PNG, JPEG, WebP or GIF."); return; }
    if (media.length >= LIMITS.images) { setSubmitErr(`Attach at most ${LIMITS.images} images.`); return; }
    setSubmitErr(null); setPicked({ file, url: URL.createObjectURL(file) });
  }
  async function attach() {
    if (!picked) return; const file = picked.file;
    if (!pendingAlt.trim()) { setSubmitErr("Describe the image in a few words so everyone can follow along."); return; }
    setSubmitErr(null); setUploading({ name: file.name, frac: 0 });
    try {
      const m = await api.uploadImage(file, pendingAlt.trim(), (frac) => setUploading({ name: file.name, frac }));
      setMedia((x) => [...x, m]); setPendingAlt(""); setPicked(null);
    } catch (e) { setSubmitErr(e instanceof Error ? e.message : "Upload failed"); } finally { setUploading(null); }
  }
  async function dropMedia(id: string) { setMedia((x) => x.filter((m) => m.id !== id)); void api.removeUpload(id).catch(() => undefined); }

  async function submit() {
    setBusy(true); setSubmitErr(null);
    try {
      const alt = d.alt.trim() || media[0]?.alt || "";
      await api.createPost(d.kind === "meme" && media.length ? { ...post, meme: { panels: post.meme?.panels ?? [], alt } } : post);
      void api.deleteDraft(d.kind).catch(() => undefined);
      ui.bumpPosts(); ui.closeComposer(); ui.toast("Posted", "good");
    } catch (e) { setSubmitErr(e instanceof Error ? e.message : "Couldn't post"); } finally { setBusy(false); }
  }
  function discard() { void api.deleteDraft(d.kind).catch(() => undefined); setD({ ...blank(), kind: d.kind }); setRestored(false); ui.toast("Draft discarded"); }

  const remaining = LIMITS.body - d.body.length;
  return (
    <Sheet open onClose={() => ui.closeComposer()} title="New post">
      <div className="stack-form">
        {restored && !isEmpty(d) ? <p className="hint">Draft restored. <button type="button" className="toast-act" style={{ color: "var(--accent-text)" }} onClick={discard}>Discard draft</button></p> : null}
        <div className="chips" role="tablist" aria-label="Post type" style={{ padding: 0 }}>
          {KINDS.map((k) => <button key={k.id} type="button" role="tab" className="chip" aria-selected={d.kind === k.id} onClick={() => patch({ kind: k.id })}>{k.label}</button>)}
        </div>

        {d.kind === "code" ? (
          <>
            <div className="field"><label htmlFor="c-title">Title</label><input id="c-title" className="input" value={d.code.title} maxLength={LIMITS.title} onChange={(e: InputEv) => patch({ code: { ...d.code, title: e.target.value } })} placeholder="What does this do?" /></div>
            <div className="row">
              <div className="field" style={{ flex: 1 }}><label htmlFor="c-lang">Language</label>
                <select id="c-lang" className="select" value={d.code.language} onChange={(e: InputEv) => patch({ code: { ...d.code, language: e.target.value, touchedLang: true } })}>
                  {LANGUAGES.map((l) => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}
                </select></div>
              <Button size="sm" onClick={() => { const g = detectLanguage(d.code.source); if (g) patch({ code: { ...d.code, language: g, touchedLang: true } }); else ui.toast("Couldn't detect the language. Pick one from the list."); }}>Detect</Button>
              <Button size="sm" onClick={() => patch({ code: { ...d.code, source: d.code.source.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").replace(/\n+$/, "") } })}>Trim whitespace</Button>
            </div>
            <div className="field"><label htmlFor="c-src">Code</label>
              <textarea id="c-src" className="textarea code-input" rows={9} spellCheck={false} value={d.code.source}
                onChange={(e: InputEv) => { const v = e.target.value; const g = !d.code.touchedLang && v.length > 20 ? detectLanguage(v) : null; patch({ code: { ...d.code, source: v, ...(g ? { language: g } : {}) } }); }} />
              <span className={`hint ${d.code.source.length > LIMITS.code ? "bad" : ""}`}>{d.code.source.length.toLocaleString()} / {LIMITS.code.toLocaleString()} characters. Code is stored and displayed only. It is never run.</span></div>
            <div className="field"><label htmlFor="c-desc">Description (optional)</label><input id="c-desc" className="input" value={d.code.description} onChange={(e: InputEv) => patch({ code: { ...d.code, description: e.target.value } })} /></div>
          </>
        ) : null}

        {d.kind === "project" ? (
          <>
            <div className="field"><label htmlFor="p-name">Project name</label><input id="p-name" className="input" value={d.project.name} onChange={(e: InputEv) => patch({ project: { ...d.project, name: e.target.value } })} /></div>
            <div className="field"><label htmlFor="p-sum">What does it do?</label><textarea id="p-sum" className="textarea" rows={3} value={d.project.summary} onChange={(e: InputEv) => patch({ project: { ...d.project, summary: e.target.value } })} /></div>
            <div className="field"><label htmlFor="p-stack">Stack (comma or space separated)</label><input id="p-stack" className="input" value={d.project.stack} onChange={(e: InputEv) => patch({ project: { ...d.project, stack: e.target.value } })} /></div>
            <div className="field"><label htmlFor="p-repo">Repository link (optional)</label><input id="p-repo" className="input" inputMode="url" value={d.project.repo} onChange={(e: InputEv) => patch({ project: { ...d.project, repo: e.target.value } })} /></div>
          </>
        ) : null}

        {d.kind === "link" ? (
          <>
            <div className="field"><label htmlFor="l-url">Link</label><input id="l-url" className="input" inputMode="url" placeholder="https://" value={d.link.url} onChange={(e: InputEv) => patch({ link: { ...d.link, url: e.target.value } })} /></div>
            <div className="field"><label htmlFor="l-title">Title</label><input id="l-title" className="input" value={d.link.title} onChange={(e: InputEv) => patch({ link: { ...d.link, title: e.target.value } })} />
              <span className="hint">Previews are written by you. Stack & Chill doesn't fetch other sites on your behalf.</span></div>
          </>
        ) : null}

        {d.kind === "meme" ? (
          <>
            {d.panels.map((p, i) => (
              <div className="row" key={i}>
                <div className="field" style={{ flex: 1 }}><label htmlFor={`m-${i}`}>Panel {i + 1} caption</label><input id={`m-${i}`} className="input" maxLength={LIMITS.caption} value={p.caption} onChange={(e: InputEv) => patch({ panels: d.panels.map((q, j) => (j === i ? { ...q, caption: e.target.value } : q)) })} /></div>
                <div className="field"><label htmlFor={`mm-${i}`}>Mood</label><select id={`mm-${i}`} className="select" value={p.mood} onChange={(e: InputEv) => patch({ panels: d.panels.map((q, j) => (j === i ? { ...q, mood: e.target.value as MemePanel["mood"] } : q)) })}>{MOODS.map((m) => <option key={m}>{m}</option>)}</select></div>
              </div>
            ))}
            <div className="row">
              {d.panels.length < LIMITS.panels ? <Button size="sm" onClick={() => patch({ panels: [...d.panels, { caption: "", mood: "calm" }] })}>Add panel</Button> : null}
              {d.panels.length > 1 ? <Button size="sm" variant="ghost" onClick={() => patch({ panels: d.panels.slice(0, -1) })}>Remove last</Button> : null}
            </div>
            <div className="field"><label htmlFor="m-alt">Alt text</label><input id="m-alt" className="input" value={d.alt} maxLength={LIMITS.alt} onChange={(e: InputEv) => patch({ alt: e.target.value })} placeholder="Describe the meme for people who can't see it" /></div>
            <span className="hint">Add captions to build a panel meme, or attach an image below. Video isn\'t supported.</span>
          </>
        ) : null}

        <div className="field"><label htmlFor="body">{d.kind === "question" ? "Your question" : d.kind === "text" ? "What's on your mind?" : "Say something (optional)"}</label>
          <textarea id="body" className="textarea" value={d.body} onChange={(e: InputEv) => patch({ body: e.target.value })} aria-describedby="body-count" />
          <span id="body-count" className={`hint ${remaining < 0 ? "bad" : ""}`}>{remaining < 200 ? `${remaining} characters left. ` : ""}Use **bold**, *italic*, `code`, #tags and @mentions.</span></div>
        <div className="field">
          <span className="label">Photos (optional, up to {LIMITS.images})</span>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden aria-label="Choose image file" disabled={!!uploading} onChange={(e: InputEv) => { choose((e.target as unknown as { files?: File[] }).files?.[0]); }} />
          {picked ? (
            <div className="picked">
              <img src={picked.url} alt="Selected photo preview" />
              <div className="stack-form">
                <label htmlFor="img-alt">Describe this photo</label>
                <input id="img-alt" className="input" placeholder="For example: a laptop showing a failing test" value={pendingAlt} maxLength={LIMITS.alt} autoFocus onChange={(e: InputEv) => setPendingAlt(e.target.value)} />
                <div className="row"><Button variant="primary" busy={!!uploading} disabled={!pendingAlt.trim()} onClick={() => { void attach(); }}>Attach photo</Button><Button variant="ghost" disabled={!!uploading} onClick={() => { setPicked(null); setPendingAlt(""); }}>Cancel</Button></div>
              </div>
            </div>
          ) : <div><Button variant="tinted" disabled={media.length >= LIMITS.images} onClick={() => fileRef.current?.click()}>Add a photo</Button></div>}
          <span className="hint">PNG, JPEG, WebP or GIF. Large photos are shrunk on your device before upload. Location data is removed.</span>
          {uploading ? <progress max={1} value={uploading.frac} aria-label={`Uploading ${uploading.name}`} /> : null}
          {media.length ? <div className="row" style={{ flexWrap: "wrap" }}>{media.map((m) => <span key={m.id} className="chip"><img src={m.url} alt={m.alt} width="40" height="40" style={{ objectFit: "cover", borderRadius: 8 }} /><button type="button" className="toast-act" onClick={() => { void dropMedia(m.id); }} aria-label={`Remove image: ${m.alt}`}>Remove</button></span>)}</div> : null}
        </div>
        <div className="field"><label htmlFor="tags">Tags (optional, up to {LIMITS.tags})</label><input id="tags" className="input" value={d.tags} onChange={(e: InputEv) => patch({ tags: e.target.value })} placeholder="go concurrency" /></div>

        {!isEmpty(d) ? (
          <div className="preview" aria-live="polite"><span className="label">Preview</span>
            {d.body ? <p className="post-body"><RichText text={d.body} /></p> : null}
            {post.code && post.code.source.trim() ? <CodeBlock code={{ ...post.code, title: post.code.title || "Untitled", revision: 1 }} startExpanded /> : null}
            {post.meme && post.meme.panels.length ? <div className="media"><img alt={post.meme.alt || "Meme preview"} src={svgDataUrl(memeSvg({ ...post.meme, author: "you" }))} width="660" height="190" /></div> : null}
          </div>
        ) : null}

        {error || submitErr ? <p className="hint bad" role="alert">{submitErr ?? error}</p> : null}
        <div className="row"><span className="spacer" /><Button variant="primary" onClick={submit} busy={busy} disabled={(isEmpty(d) && media.length === 0) || !!error || !!uploading}>Post</Button></div>
      </div>
    </Sheet>
  );
}
