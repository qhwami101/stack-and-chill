import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import type { ChatMessage, Conversation, ReactionKind, UserLite } from "../data/types";
import { onRealtime, sendTyping } from "../data/realtime";
import { Avatar } from "../components/Avatar";
import { Button, Empty, ErrorState, Icon, IconButton, Link, Sheet, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { useMe } from "../data/session";
import { timeAgo } from "../lib/format";
import { navigate } from "../lib/router";
import { ui } from "../lib/store";
import type { InputEv } from "../lib/dom";

const REACTS: { kind: ReactionKind; icon: string; label: string }[] = [
  { kind: "like", icon: "code", label: "Like" }, { kind: "fire", icon: "fire", label: "Fire" }, { kind: "mind", icon: "mind", label: "Mind blown" }, { kind: "bug", icon: "bug", label: "Bug" },
];
const nameOf = (c: Conversation) => (c.kind === "group" ? c.title ?? "Group" : c.with?.displayName ?? "Conversation");

function GroupAvatar({ members, size = 48 }: { members: UserLite[]; size?: number }) {
  const shown = members.slice(0, 2);
  return (
    <span className="group-av" style={{ width: size, height: size }} aria-hidden="true">
      {shown.length ? shown.map((m, i) => <span key={m.id} className={`ga ga-${i}`}><Avatar cfg={m.avatar} size={Math.round(size * 0.62)} /></span>) : <Icon name="users" size={size / 2} />}
    </span>
  );
}

/** People picker: search by name, tap to select. `exclude` hides people already in the chat. */
function PeoplePicker({ selected, onToggle, exclude = [] }: { selected: UserLite[]; onToggle: (u: UserLite) => void; exclude?: string[] }) {
  const me = useMe();
  const [term, setTerm] = useState(""); const [found, setFound] = useState<UserLite[]>([]); const [busy, setBusy] = useState(false);
  useEffect(() => {
    const t = term.trim(); if (t.length < 2) { setFound([]); return; }
    const ctl = new AbortController(); setBusy(true);
    const id = setTimeout(() => { api.search(t, "users", false, ctl.signal).then((r) => setFound(r.users), () => undefined).finally(() => setBusy(false)); }, 250);
    return () => { clearTimeout(id); ctl.abort(); };
  }, [term]);
  const isSel = (u: UserLite) => selected.some((s) => s.id === u.id);
  return (
    <div className="stack-form">
      {selected.length ? <div className="chips" style={{ padding: 0 }}>{selected.map((u) => <button key={u.id} type="button" className="chip" aria-selected="true" onClick={() => onToggle(u)}>@{u.techName} ×</button>)}</div> : null}
      <div className="field"><label htmlFor="pp-q">Find people</label><input id="pp-q" className="input" placeholder="Search by name or Tech Name" value={term} onChange={(e: InputEv) => setTerm(e.target.value)} /></div>
      {busy ? <p className="hint" role="status">Searching…</p> : null}
      <div>{found.filter((u) => u.id !== me?.id && !exclude.includes(u.id)).map((u) => (
        <button key={u.id} type="button" className="list-row" style={{ width: "100%", border: 0, background: "transparent", textAlign: "left" }} aria-pressed={isSel(u)} onClick={() => onToggle(u)}>
          <Avatar cfg={u.avatar} size={40} /><span className="grow"><b>{u.displayName}</b><span className="muted">@{u.techName}</span></span>{isSel(u) ? <Icon name="check" size={18} /> : null}
        </button>))}</div>
    </div>
  );
}

function NewGroupSheet({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState(""); const [people, setPeople] = useState<UserLite[]>([]); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const toggle = (u: UserLite) => setPeople((p) => (p.some((x) => x.id === u.id) ? p.filter((x) => x.id !== u.id) : p.length >= 24 ? p : [...p, u]));
  async function create() {
    setBusy(true); setErr(null);
    try { const r = await api.createGroup(title.trim(), people.map((p) => p.id)); onClose(); navigate(`/messages/${r.id}`); }
    catch (e) { setErr(e instanceof Error ? e.message : "Couldn't create the group."); } finally { setBusy(false); }
  }
  return (
    <Sheet open onClose={onClose} title="New group">
      <div className="stack-form">
        <div className="field"><label htmlFor="g-title">Group name</label><input id="g-title" className="input" maxLength={60} value={title} onChange={(e: InputEv) => setTitle(e.target.value)} /></div>
        <PeoplePicker selected={people} onToggle={toggle} />
        {err ? <p className="hint bad" role="alert">{err}</p> : null}
        <Button variant="primary" busy={busy} disabled={!title.trim() || people.length === 0} onClick={() => { void create(); }}>Create group ({people.length + 1} people)</Button>
      </div>
    </Sheet>
  );
}

export function MessagesPage() {
  const list = useAsync(() => api.listConversations(), []);
  const [creating, setCreating] = useState(false);
  useEffect(() => onRealtime((e) => { if (e.type === "message" || e.type === "conversation") list.reload(); }), [list]);
  const items = list.data ?? [];
  return (
    <>
      <div className="row" style={{ padding: "0 var(--s-4)" }}><h1 className="page-title spacer" style={{ padding: 0 }}>{t("Messages")}</h1><Button size="sm" variant="tinted" onClick={() => setCreating(true)}><Icon name="users" size={16} /> New group</Button></div>
      <p className="hint" style={{ padding: "0 var(--s-4) var(--s-2)" }}>Messages are private to the people in the chat. Staff can't browse them. They only see a message if someone reports it.</p>
      {list.loading && !list.data ? <div className="feed"><Skeleton lines={1} /><Skeleton lines={1} /></div> : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
        : items.length === 0 ? <Empty title="No conversations yet" hint="Open a profile and choose Message, or start a group." action={<Button variant="primary" onClick={() => navigate("/explore")}>Find people</Button>} />
        : <div className="feed" style={{ padding: "0 var(--s-4)" }}>
          {items.map((c: Conversation) => (
            <Link key={c.id} to={`/messages/${c.id}`} className="list-row" label={`${c.kind === "group" ? "Group" : "Conversation with"} ${nameOf(c)}${c.unread ? `, ${c.unread} unread` : ""}`}>
              {c.kind === "group" ? <GroupAvatar members={c.members} /> : <Avatar cfg={c.with!.avatar} size={48} />}
              <span className="grow"><b>{nameOf(c)}{c.kind === "group" ? <span className="muted" style={{ display: "inline", fontWeight: 400 }}> · {c.memberCount}</span> : null}</b><span className={c.unread ? "" : "muted"} style={c.unread ? { fontWeight: 600 } : undefined}>{c.last ? `${c.last.fromMe ? "You: " : ""}${c.last.body}` : "No messages yet"}</span></span>
              <span className="muted" style={{ fontSize: "var(--fs-caption)" }}>{c.last ? timeAgo(c.last.at) : ""}</span>
              {c.unread ? <span className="dot" style={{ position: "static" }} aria-hidden="true">{c.unread}</span> : null}
            </Link>
          ))}
        </div>}
      {creating ? <NewGroupSheet onClose={() => setCreating(false)} /> : null}
    </>
  );
}

function MembersSheet({ conv, onClose, onChanged }: { conv: Conversation; onClose: () => void; onChanged: () => void }) {
  const me = useMe();
  const mem = useAsync(() => api.listGroupMembers(conv.id), [conv.id]);
  const [title, setTitle] = useState(conv.title ?? ""); const [adding, setAdding] = useState(false); const [picked, setPicked] = useState<UserLite[]>([]);
  const admin = conv.myRole === "admin";
  async function act(fn: () => Promise<unknown>, ok: string) { try { await fn(); ui.toast(ok, "good"); mem.reload(); onChanged(); } catch (e) { ui.toast(e instanceof Error ? e.message : "That didn't work.", "bad"); } }
  return (
    <Sheet open onClose={onClose} title="Group details">
      <div className="stack-form">
        {admin ? <form className="row" onSubmit={(e: InputEv) => { e.preventDefault(); void act(() => api.renameGroup(conv.id, title.trim()), "Renamed"); }}><div className="field grow"><label htmlFor="gd-t">Group name</label><input id="gd-t" className="input" maxLength={60} value={title} onChange={(e: InputEv) => setTitle(e.target.value)} /></div><Button type="submit" disabled={!title.trim() || title.trim() === conv.title}>Save</Button></form> : <h2 className="section-title">{conv.title}</h2>}
        <h3 className="section-title">{conv.memberCount} people</h3>
        {mem.loading && !mem.data ? <Skeleton lines={2} /> : (mem.data ?? []).map((m) => (
          <div key={m.user.id} className="list-row"><Avatar cfg={m.user.avatar} size={40} /><span className="grow"><b>{m.user.displayName}{m.user.id === me?.id ? " (you)" : ""}</b><span className="muted">@{m.user.techName}{m.role === "admin" ? " · admin" : ""}</span></span>
            {admin && m.user.id !== me?.id ? <Button size="sm" variant="danger" onClick={() => { void act(() => api.removeGroupMember(conv.id, m.user.id), "Removed"); }}>Remove</Button> : null}</div>))}
        {admin ? (adding ? <><PeoplePicker selected={picked} exclude={(mem.data ?? []).map((m) => m.user.id)} onToggle={(u) => setPicked((p) => (p.some((x) => x.id === u.id) ? p.filter((x) => x.id !== u.id) : [...p, u]))} />
          <div className="row"><Button onClick={() => { setAdding(false); setPicked([]); }}>Cancel</Button><Button variant="primary" disabled={!picked.length} onClick={() => { void act(() => api.addGroupMembers(conv.id, picked.map((p) => p.id)), "Added").then(() => { setAdding(false); setPicked([]); }); }}>Add {picked.length || ""}</Button></div></>
          : <Button onClick={() => setAdding(true)}><Icon name="plus" size={16} /> Add people</Button>) : null}
        <Button variant="danger" onClick={() => { void act(() => api.removeGroupMember(conv.id, me!.id), "You left the group").then(() => { onClose(); navigate("/messages"); }); }}>Leave group</Button>
        <p className="hint">New people can't see messages from before they joined.</p>
      </div>
    </Sheet>
  );
}

export function ThreadPage({ id }: { id: string }) {
  const conv = useAsync(() => api.getConversation(id), [id]);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [older, setOlder] = useState<string | null>(null);
  const [readSeqs, setReadSeqs] = useState<number[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [typers, setTypers] = useState<Record<string, number>>({});
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [image, setImage] = useState<{ id: string; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [openMsg, setOpenMsg] = useState<string | null>(null);
  const [info, setInfo] = useState(false);
  const end = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const lastTyping = useRef(0);

  const load = useCallback(async () => {
    try { const r = await api.listMessages(id); setMsgs([...r.items].sort((a, b) => a.seq - b.seq)); setOlder(r.next); setReadSeqs(r.readSeqs); setLoaded(true); setLoadErr(null); void api.markConversationRead(id).catch(() => undefined); }
    catch (e) { setLoadErr(e instanceof Error ? e.message : "Couldn't load messages"); }
  }, [id]);
  useEffect(() => { setLoaded(false); setMsgs([]); setReplyTo(null); setImage(null); void load(); }, [load]);
  useEffect(() => onRealtime((e) => {
    if (e.type === "message" && e.conversationId === id) { setMsgs((m) => (m.some((x) => x.seq === e.message.seq) ? m : [...m, e.message])); void api.markConversationRead(id).catch(() => undefined); setTypers({}); }
    if (e.type === "read" && e.conversationId === id) setReadSeqs((r) => r.map((x) => Math.max(x, e.seq)).concat(r.length ? [] : [e.seq]));
    if (e.type === "typing" && e.conversationId === id) { const k = e.userId ?? "x"; setTypers((t) => ({ ...t, [k]: Date.now() })); setTimeout(() => setTypers((t) => { const n = { ...t }; if (Date.now() - (n[k] ?? 0) >= 2900) delete n[k]; return n; }), 3000); }
    if (e.type === "reaction" && e.conversationId === id) setMsgs((m) => m.map((x) => (x.id === e.messageId ? { ...x, reactions: e.reactions } : x)));
    if (e.type === "conversation" && e.conversationId === id) conv.reload();
  }), [id, conv]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs.length, Object.keys(typers).length]);

  if (conv.loading && !conv.data) return <div className="feed"><Skeleton lines={2} /></div>;
  // The server only returns conversations this person participates in; anything else is a 404.
  if (conv.error || !conv.data) return <Empty title="Conversation not found" hint="It may not exist, or you aren't part of it." action={<Button onClick={() => navigate("/messages")}>Back to messages</Button>} />;
  const c = conv.data; const group = c.kind === "group"; const u = c.with;

  async function send() {
    const body = text.trim();
    if (!body && !image) return;
    setBusy(true);
    try {
      const m = await api.sendMessage(id, { ...(body ? { body } : {}), ...(replyTo ? { replyTo: replyTo.id } : {}), ...(image ? { mediaId: image.id } : {}) });
      setMsgs((x) => (x.some((y) => y.seq === m.seq) ? x : [...x, m])); setText(""); setReplyTo(null); setImage(null);
    } catch (e) { ui.toast(e instanceof Error ? e.message : "Message not sent.", "bad"); }
    finally { setBusy(false); }
  }
  async function pickFile(f: File | undefined) {
    if (!f) return; setUploading(true);
    try { const r = await api.uploadChatImage(f); setImage({ id: r.id, url: r.url }); } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't upload that image.", "bad"); } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ""; }
  }
  async function react(m: ChatMessage, kind: ReactionKind) {
    try { const r = await api.reactToMessage(m.id, kind); setMsgs((x) => x.map((y) => (y.id === m.id ? { ...y, reactions: r.reactions, myReaction: r.myReaction } : y))); setOpenMsg(null); }
    catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't react.", "bad"); }
  }
  async function loadOlder() { if (!older) return; try { const r = await api.listMessages(id, older); setMsgs((x) => [...r.items, ...x].sort((a, b) => a.seq - b.seq)); setOlder(r.next); } catch { ui.toast("Couldn't load earlier messages.", "bad"); } }
  const lastMine = [...msgs].reverse().find((m) => m.fromMe);
  const seenBy = lastMine ? readSeqs.filter((s) => s >= lastMine.seq).length : 0;
  const typingNames = Object.keys(typers).length;
  return (
    <>
      <div className="row" style={{ padding: "var(--s-3) var(--s-2)" }}>
        <IconButton name="back" label="Back to messages" onClick={() => navigate("/messages")} />
        {group ? <button type="button" className="row" style={{ border: 0, background: "transparent", textAlign: "left" }} onClick={() => setInfo(true)} aria-label={`Group details for ${c.title}`}><GroupAvatar members={c.members} size={40} /><span><b>{c.title}</b><br /><span className="muted" style={{ fontSize: "var(--fs-caption)" }}>{c.memberCount} people</span></span></button>
          : <Link to={`/u/${u!.techName}`} className="row"><Avatar cfg={u!.avatar} size={36} /><span><b>{u!.displayName}</b><br /><span className="muted" style={{ fontSize: "var(--fs-caption)" }}>@{u!.techName}</span></span></Link>}
        <span className="spacer" />
        {group ? <IconButton name="users" label="Group details" onClick={() => setInfo(true)} /> : null}
      </div>
      <div className="feed thread" role="log" aria-live="polite" aria-label={`Conversation: ${nameOf(c)}`}>
        {older ? <div className="more-row"><Button size="sm" onClick={() => { void loadOlder(); }}>Earlier messages</Button></div> : null}
        {loadErr ? <ErrorState message={loadErr} onRetry={() => { void load(); }} /> : !loaded ? <Skeleton lines={2} /> : msgs.length === 0 ? <p className="muted" style={{ textAlign: "center" }}>{group ? "Say hello to the group." : `Say hello to @${u!.techName}.`}</p>
          : msgs.map((m) => {
            const tot = m.reactions.like + m.reactions.fire + m.reactions.mind + m.reactions.bug;
            return (
              <div key={m.id} className={`msg ${m.fromMe ? "me" : "them"}`}>
                {group && !m.fromMe && m.sender ? <span className="msg-name">{m.sender.displayName}</span> : null}
                <div className={`bubble ${m.fromMe ? "me" : "them"}`}>
                  {m.replyTo ? <div className="quote"><b>{m.replyTo.senderName}</b><span>{m.replyTo.body || (m.replyTo.hasImage ? "Photo" : "")}</span></div> : null}
                  {m.media ? <img className="msg-img" src={m.media.url} width={m.media.width} height={m.media.height} alt="Photo sent in this chat" loading="lazy" /> : null}
                  {m.body}
                  {m === lastMine && seenBy > 0 ? <span className="muted" style={{ display: "block", fontSize: "var(--fs-caption)" }}>{group ? `Seen by ${seenBy}` : "Seen"}</span> : null}
                </div>
                {tot > 0 ? <div className="react-row">{REACTS.filter((r) => m.reactions[r.kind] > 0).map((r) => <span key={r.kind} className={`react-chip${m.myReaction === r.kind ? " on" : ""}`}><Icon name={r.icon} size={14} />{m.reactions[r.kind]}</span>)}</div> : null}
                <button type="button" className="msg-more" aria-label="Message options" aria-expanded={openMsg === m.id} onClick={() => setOpenMsg(openMsg === m.id ? null : m.id)}><Icon name="more" size={16} /></button>
                {openMsg === m.id ? (
                  <div className="msg-actions" role="group" aria-label="Message options">
                    <IconButton name="reply" label="Reply" size={18} onClick={() => { setReplyTo(m); setOpenMsg(null); document.getElementById("msg")?.focus(); }} />
                    {REACTS.map((r) => <IconButton key={r.kind} name={r.icon} label={r.label} size={18} active={m.myReaction === r.kind} onClick={() => { void react(m, r.kind); }} />)}
                    {!m.fromMe ? <IconButton name="flag" label="Report this message" size={18} onClick={() => { setOpenMsg(null); void api.report("message", m.id, "abuse", "").then(() => ui.toast("Thanks, we'll review it.", "good"), (e: unknown) => ui.toast(e instanceof Error ? e.message : "Couldn't send the report.", "bad")); }} /> : null}
                  </div>) : null}
              </div>);
          })}
        {typingNames > 0 ? <div className="bubble them" aria-label={group ? "Someone is typing" : `${u?.techName ?? "They"} is typing`}>…</div> : null}
        <div ref={end} />
      </div>
      {replyTo ? <div className="reply-bar"><span className="grow"><b>Replying to {replyTo.fromMe ? "yourself" : replyTo.sender?.displayName ?? "message"}</b><span className="muted">{replyTo.body || "Photo"}</span></span><IconButton name="close" label="Cancel reply" size={18} onClick={() => setReplyTo(null)} /></div> : null}
      {image ? <div className="reply-bar"><img src={image.url} alt="Selected photo" width={48} height={48} style={{ objectFit: "cover", borderRadius: 8 }} /><span className="grow muted">Photo ready to send</span><IconButton name="close" label="Remove photo" size={18} onClick={() => { void api.removeUpload(image.id).catch(() => undefined); setImage(null); }} /></div> : null}
      <form className="composer-bar" onSubmit={(e: InputEv) => { e.preventDefault(); void send(); }}>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e: InputEv) => { void pickFile(e.target.files?.[0]); }} />
        <IconButton name="image" label={uploading ? "Uploading photo…" : "Attach a photo"} onClick={() => fileRef.current?.click()} />
        <label className="sr" htmlFor="msg">Message</label>
        <input id="msg" className="input" value={text} maxLength={2000} placeholder="Message" onChange={(e: InputEv) => { setText(e.target.value); const n = Date.now(); if (n - lastTyping.current > 2000) { lastTyping.current = n; sendTyping(id); } }} />
        <Button type="submit" variant="primary" label="Send message" disabled={(!text.trim() && !image) || uploading} busy={busy}><Icon name="send" size={18} /></Button>
      </form>
      {info && group ? <MembersSheet conv={c} onClose={() => setInfo(false)} onChanged={conv.reload} /> : null}
    </>
  );
}
