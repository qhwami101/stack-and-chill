import { useEffect, useRef, useState } from "react";
import type { Post, ReactionKind } from "../data/types";
import * as api from "../data/api";
import { applyReaction } from "../lib/postOps";
import { compact, timeAgo } from "../lib/format";
import { copyText, downloadMemePng, svgDataUrl } from "../lib/download";
import { memeSvg } from "../lib/watermark";
import { ui } from "../lib/store";
import { navigate } from "../lib/router";
import { Avatar } from "./Avatar";
import { CodeBlock } from "./CodeBlock";
import { RichText } from "./RichText";
import { Button, Icon, IconButton, Link, Sheet } from "./ui";
import type { InputEv } from "../lib/dom";
import { safeHref } from "../lib/format";
import { LIMITS } from "../lib/postRules";

const REACTIONS: { kind: ReactionKind; icon: string; label: string }[] = [
  { kind: "like", icon: "code", label: "Like" },
  { kind: "fire", icon: "fire", label: "Fire" },
  { kind: "mind", icon: "mind", label: "Mind blown" },
  { kind: "bug", icon: "bug", label: "Found a bug" },
];
const KIND_LABEL: Record<string, string> = { code: "Code", meme: "Meme", project: "Project", question: "Question", link: "Link", text: "" };

export function PostCard({ post: initial, onChanged, detail = false }: { post: Post; onChanged?: () => void; detail?: boolean }) {
  const [post, setPost] = useState(initial);
  const [picker, setPicker] = useState(false);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<null | "report" | "edit">(null);
  const [pop, setPop] = useState(false);
  const wrap = useRef<HTMLElement | null>(null);
  useEffect(() => setPost(initial), [initial]);

  const author = post.author;
  const mine = post.mine;

  useEffect(() => {
    if (!picker && !menu) return;
    const close = (e: MouseEvent) => { if (wrap.current && !wrap.current.contains(e.target as Node)) { setPicker(false); setMenu(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setPicker(false); setMenu(false); } };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [picker, menu]);

  /** Optimistic update with rollback: UI changes instantly; if the request fails we restore and offer a retry. */
  async function optimistic(apply: (p: Post) => Post, call: () => Promise<unknown>, failMsg: string) {
    const before = post;
    setPost(apply(before));
    try { await call(); } catch {
      setPost(before);
      ui.toast(failMsg, "bad", { label: "Retry", run: () => { void optimistic(apply, call, failMsg); } });
    }
  }
  const react = (k: ReactionKind) => {
    setPicker(false); setPop(true); setTimeout(() => setPop(false), 400);
    return optimistic((p) => applyReaction(p, k), () => api.react(post.id, k), "Couldn't save your reaction.");
  };
  const toggleBookmark = () => optimistic((p) => ({ ...p, bookmarked: !p.bookmarked }), () => api.setBookmark(post.id, !post.bookmarked), "Couldn't update your bookmark.");
  const toggleRepost = () => {
    if (mine) { ui.toast("You can't repost your own post.", "info"); return Promise.resolve(); }
    return optimistic((p) => ({ ...p, reposted: !p.reposted, reposts: Math.max(0, p.reposts + (p.reposted ? -1 : 1)) }), () => api.repost(post.id, !post.reposted), "Couldn't repost.");
  };
  const link = `${location.origin}/post/${post.id}`;
  async function share() {
    const nav = navigator as Navigator & { share?: (d: { url: string; title?: string }) => Promise<void> };
    if (nav.share) { try { await nav.share({ url: link, title: `${author?.techName} on Stack & Chill` }); return; } catch { /* cancelled: fall through to copy */ } }
    ui.toast((await copyText(link)) ? "Link copied" : "Couldn't copy the link", "good");
  }
  const total = post.reactions.like + post.reactions.fire + post.reactions.mind + post.reactions.bug;
  const myIcon = REACTIONS.find((r) => r.kind === post.myReaction)?.icon ?? "code";

  async function remove() {
    setMenu(false);
    try { await api.deletePost(post.id); ui.toast("Post deleted", "good"); ui.bumpPosts(); onChanged?.(); if (detail) navigate("/"); } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't delete", "bad"); }
  }
  async function block() {
    setMenu(false);
    try { await api.setBlock(author.id, true); ui.toast(`Blocked @${author?.techName}`, "good", { label: "Undo", run: () => { void api.setBlock(author.id, false).then(() => { ui.bumpPosts(); onChanged?.(); }); } }); ui.bumpPosts(); onChanged?.(); }
    catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't block", "bad"); }
  }

  return (
    <article className="post post-in" ref={wrap} aria-label={`${KIND_LABEL[post.kind] || "Post"} by ${author.techName}`}>
      <Link to={`/u/${author.techName}`} label={`${author.techName}'s profile`}><Avatar cfg={author.avatar} size={44} /></Link>
      <div>
        <div className="post-head">
          <Link to={`/u/${author.techName}`} className="post-name">{author.displayName}</Link>
          {author.verified ? <span className="badge" role="img" aria-label="Verified"><Icon name="check" size={11} /></span> : null}{author.bot ? <span className="sim-pill" title="Automated account">Bot</span> : null}{author.virtual ? <span className="sim-pill" title="Admin-created test account">Simulated</span> : null}
          <span className="post-meta">@{author.techName} · <time dateTime={post.createdAt}>{timeAgo(post.createdAt)}</time>{post.editedAt ? " · edited" : ""}</span>
          <span className="more">
            <IconButton name="more" label="More actions" onClick={() => { setMenu(!menu); setPicker(false); }} />
            {menu ? (
              <div className="menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { setMenu(false); void share(); }}><Icon name="link" size={18} />Copy link</button>
                {mine ? <button type="button" role="menuitem" onClick={() => { setMenu(false); setSheet("edit"); }}><Icon name="edit" size={18} />Edit</button> : null}
                {mine ? <button type="button" role="menuitem" className="danger" onClick={remove}><Icon name="trash" size={18} />Delete</button> : null}
                {!mine ? <button type="button" role="menuitem" onClick={() => { setMenu(false); setSheet("report"); }}><Icon name="flag" size={18} />Report</button> : null}
                {!mine ? <button type="button" role="menuitem" className="danger" onClick={block}><Icon name="lock" size={18} />Block @{author.techName}</button> : null}
              </div>
            ) : null}
          </span>
        </div>
        {KIND_LABEL[post.kind] && post.kind !== "text" ? <span className="kind-tag"><Icon name={post.kind === "code" ? "code" : post.kind === "meme" ? "image" : post.kind === "link" ? "link" : post.kind === "question" ? "chat" : "star"} size={13} />{KIND_LABEL[post.kind]}</span> : null}
        {post.body ? <p className="post-body"><RichText text={post.body} /></p> : null}

        {post.code ? <CodeBlock code={post.code} startExpanded={detail} /> : null}
        {post.meme ? (
          <div className="media">
            <img src={svgDataUrl(memeSvg({ ...post.meme, author: author.techName }))} alt={post.meme.alt} loading="lazy" width="660" height="190" />
          </div>
        ) : null}
        {post.meme ? <div className="row" style={{ marginTop: "var(--s-1)" }}><Button size="sm" variant="ghost" onClick={() => { downloadMemePng({ ...post.meme!, author: author.techName }, `stackchill-${post.id}.png`).then(() => ui.toast("Saved with the Stack & Chill watermark", "good"), () => ui.toast("Couldn't create the image", "bad")); }}><Icon name="download" size={16} />Save image</Button></div> : null}
        {post.project ? (
          <div className="project"><h4>{post.project.name}</h4><p>{post.project.summary}</p>
            <div className="stack">{post.project.stack.map((s) => <span key={s}>{s}</span>)}</div>
            {post.project.repo && safeHref(/^https?:/i.test(post.project.repo) ? post.project.repo : `https://${post.project.repo}`) ? <a className="tag" href={safeHref(/^https?:/i.test(post.project.repo) ? post.project.repo : `https://${post.project.repo}`) ?? undefined} target="_blank" rel="noopener noreferrer nofollow ugc">{post.project.repo}</a> : null}
          </div>
        ) : null}
        {post.link && safeHref(post.link.url) ? <a className="linkcard" href={safeHref(post.link.url) ?? undefined} target="_blank" rel="noopener noreferrer nofollow ugc"><strong>{post.link.title || post.link.url}</strong><span>{new URL(post.link.url).hostname}</span></a> : null}
        {post.tags.length ? <p className="post-meta" style={{ marginTop: "var(--s-2)" }}>{post.tags.map((t) => <Link key={t} to={`/explore?q=${encodeURIComponent("#" + t)}`} className="tag">#{t} </Link>)}</p> : null}

        <div className="actions">
          <span className="row" style={{ gap: 0 }}>
            <span className={pop ? "pop" : ""}><IconButton name={myIcon} label={post.myReaction ? `Reacted: ${post.myReaction}. Tap to undo` : "Like"} active={post.myReaction !== null} onClick={() => react(post.myReaction ?? "like")} count={total ? compact(total) : ""} /></span>
            <IconButton name="sparkle" label="Choose a reaction" onClick={() => { setPicker(!picker); setMenu(false); }} size={16} />
          </span>
          <IconButton name="comment" label={`Comments: ${post.comments}`} onClick={() => navigate(`/post/${post.id}`)} count={compact(post.comments)} />
          <IconButton name="repeat" label={post.reposted ? "Undo repost" : "Repost"} active={!!post.reposted} onClick={toggleRepost} count={compact(post.reposts)} />
          <IconButton name="bookmark" label={post.bookmarked ? "Remove bookmark" : "Bookmark"} active={post.bookmarked} onClick={toggleBookmark} />
          <IconButton name="share" label="Share" onClick={share} />
          {picker ? (
            <div className="picker" role="group" aria-label="Reactions">
              {REACTIONS.map((r) => <IconButton key={r.kind} name={r.icon} label={r.label} active={post.myReaction === r.kind} onClick={() => react(r.kind)} />)}
            </div>
          ) : null}
        </div>
      </div>

      <ReportSheet open={sheet === "report"} onClose={() => setSheet(null)} postId={post.id} />
      {sheet === "edit" ? <EditSheet post={post} onClose={() => setSheet(null)} onSaved={(p) => { setPost(p); ui.bumpPosts(); onChanged?.(); }} /> : null}
    </article>
  );
}

function ReportSheet({ open, onClose, postId }: { open: boolean; onClose: () => void; postId: string }) {
  const [reason, setReason] = useState<string>("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try { await api.report("post", postId, reason); ui.toast("Report sent. Moderators will review it.", "good"); onClose(); }
    catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't send report", "bad"); }
    finally { setBusy(false); }
  }
  return (
    <Sheet open={open} onClose={onClose} title="Report post">
      <div className="stack-form" role="radiogroup" aria-label="Reason">
        <div className="opts">
          {api.REPORT_REASONS.map((r) => <button key={r} type="button" role="radio" aria-checked={reason === r} className="opt" onClick={() => setReason(r)}>{r.replace("-", " ")}</button>)}
        </div>
        <Button variant="primary" onClick={submit} disabled={!reason} busy={busy}>Send report</Button>
      </div>
    </Sheet>
  );
}

function EditSheet({ post, onClose, onSaved }: { post: Post; onClose: () => void; onSaved: (p: Post) => void }) {
  const [body, setBody] = useState(post.body);
  const [source, setSource] = useState(post.code?.source ?? "");
  const [title, setTitle] = useState(post.code?.title ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    try {
      const p = await api.updatePost(post.id, { body, ...(post.code ? { code: { source, title } } : {}) });
      onSaved(p); ui.toast("Saved", "good"); onClose();
    } catch (e) { setErr(e instanceof Error ? e.message : "Couldn't save"); } finally { setBusy(false); }
  }
  return (
    <Sheet open onClose={onClose} title="Edit post">
      <div className="stack-form">
        {post.code ? <div className="field"><label htmlFor="e-title">Snippet title</label><input id="e-title" className="input" value={title} maxLength={LIMITS.title} onChange={(e: InputEv) => setTitle(e.target.value)} /></div> : null}
        <div className="field"><label htmlFor="e-body">Text</label><textarea id="e-body" className="textarea" value={body} maxLength={LIMITS.body} onChange={(e: InputEv) => setBody(e.target.value)} /></div>
        {post.code ? <div className="field"><label htmlFor="e-code">Code (saving changes creates a new revision)</label><textarea id="e-code" className="textarea code-input" rows={8} value={source} onChange={(e: InputEv) => setSource(e.target.value)} spellCheck={false} /></div> : null}
        {err ? <p className="hint bad" role="alert">{err}</p> : null}
        <Button variant="primary" onClick={save} busy={busy}>Save changes</Button>
      </div>
    </Sheet>
  );
}

