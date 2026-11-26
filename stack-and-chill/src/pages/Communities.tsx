import { useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import { useSession } from "../data/session";
import { PostCard } from "../components/PostCard";
import { Button, Empty, ErrorState, Link, Sheet, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { navigate } from "../lib/router";
import { ui } from "../lib/store";
import type { InputEv } from "../lib/dom";

const err = (e: unknown, f: string) => (e instanceof Error ? e.message : f);

export function CommunitiesPage() {
  const { config } = useSession();
  const [cat, setCat] = useState<string | undefined>(undefined);
  const [mine, setMine] = useState(false);
  const [create, setCreate] = useState(false);
  const q = useAsync(() => api.listCommunities({ ...(cat ? { category: cat } : {}), mine }), [cat, mine]);
  return (
    <>
      <h1 className="page-title">{t("Communities")}</h1>
      <div className="chips" role="tablist" aria-label="Filter communities">
        <button type="button" role="tab" className="chip" aria-selected={!cat && !mine} onClick={() => { setCat(undefined); setMine(false); }}>All</button>
        <button type="button" role="tab" className="chip" aria-selected={mine} onClick={() => { setMine(true); setCat(undefined); }}>Mine</button>
        {(config?.categories ?? []).map((c) => <button key={c.id} type="button" role="tab" className="chip" aria-selected={cat === c.id} onClick={() => { setCat(c.id); setMine(false); }}>{c.name}</button>)}
      </div>
      <div className="row" style={{ padding: "0 var(--s-4) var(--s-2)" }}><span className="spacer" /><Button size="sm" variant="primary" onClick={() => setCreate(true)}>New community</Button></div>
      {q.loading && !q.data ? <div className="feed"><Skeleton lines={2} /><Skeleton lines={2} /></div> : q.error ? <ErrorState message={q.error} onRetry={q.reload} />
        : (q.data?.items ?? []).length === 0 ? <Empty title="No communities here yet" hint="Start one for your language, framework or interest." action={<Button variant="primary" onClick={() => setCreate(true)}>Create a community</Button>} />
        : <div className="feed" style={{ padding: "0 var(--s-4)" }}>{(q.data?.items ?? []).map((c) => (
          <Link key={c.id} to={`/c/${c.slug}`} className="list-row"><span className="grow" style={{ whiteSpace: "normal" }}><b>{c.name}{c.visibility === "private" ? " · private" : ""}</b><span className="muted">{c.members} {c.members === 1 ? "member" : "members"}{c.description ? ` · ${c.description}` : ""}</span></span>{c.joined ? <span className="pill">Joined</span> : null}</Link>
        ))}</div>}
      {create ? <CreateSheet onClose={() => setCreate(false)} /> : null}
    </>
  );
}

function CreateSheet({ onClose }: { onClose: () => void }) {
  const { config } = useSession();
  const [f, setF] = useState({ name: "", description: "", category: "", visibility: "public" as "public" | "private", rules: "" });
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setMsg(null);
    try { const c = await api.createCommunity({ name: f.name, description: f.description, visibility: f.visibility, rules: f.rules, ...(f.category ? { category: f.category } : {}) }); onClose(); navigate(`/c/${c.slug}`); }
    catch (e) { setMsg(err(e, "Couldn't create it")); } finally { setBusy(false); }
  }
  return (
    <Sheet open onClose={onClose} title="New community">
      <div className="stack-form">
        <div className="field"><label htmlFor="cm-name">Name</label><input id="cm-name" className="input" maxLength={50} value={f.name} onChange={(e: InputEv) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="cm-desc">Description</label><textarea id="cm-desc" className="textarea" rows={2} maxLength={300} value={f.description} onChange={(e: InputEv) => setF({ ...f, description: e.target.value })} /></div>
        <div className="field"><label htmlFor="cm-cat">Category</label><select id="cm-cat" className="select" value={f.category} onChange={(e: InputEv) => setF({ ...f, category: e.target.value })}><option value="">None</option>{(config?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="field"><label htmlFor="cm-vis">Who can see it</label><select id="cm-vis" className="select" value={f.visibility} onChange={(e: InputEv) => setF({ ...f, visibility: e.target.value as "public" | "private" })}><option value="public">Anyone</option><option value="private">Members only</option></select></div>
        <div className="field"><label htmlFor="cm-rules">Rules (optional)</label><textarea id="cm-rules" className="textarea" rows={3} maxLength={1500} value={f.rules} onChange={(e: InputEv) => setF({ ...f, rules: e.target.value })} /></div>
        {msg ? <p className="hint bad" role="alert">{msg}</p> : null}
        <Button variant="primary" onClick={() => { void submit(); }} busy={busy} disabled={f.name.trim().length < 3}>Create</Button>
      </div>
    </Sheet>
  );
}

export function CommunityPage({ slug }: { slug: string }) {
  const c = useAsync(() => api.getCommunity(slug), [slug]);
  const posts = useAsync(() => (c.data?.joined || c.data?.visibility === "public" ? api.listCommunityPosts(slug).then((p) => p.items) : Promise.resolve([])), [slug, c.data?.joined]);
  if (c.loading) return <div className="feed"><Skeleton lines={3} /></div>;
  if (c.error || !c.data) return <Empty title="Community not found" hint="It may be private or no longer exist." action={<Button onClick={() => navigate("/communities")}>Browse communities</Button>} />;
  const com = c.data;
  async function toggle() { try { const r = await api.joinCommunity(slug, !com.joined); c.set(r); posts.reload(); } catch (e) { ui.toast(err(e, "Couldn't update membership"), "bad"); } }
  return (
    <>
      <div className="feed" style={{ marginBottom: "var(--s-3)" }}>
        <div style={{ padding: "var(--s-4)", display: "grid", gap: "var(--s-2)" }}>
          <h1 className="page-title" style={{ padding: 0 }}>{com.name}</h1>
          <p className="muted">{com.members} {com.members === 1 ? "member" : "members"} · {com.visibility === "private" ? "Members only" : "Public"}</p>
          {com.description ? <p>{com.description}</p> : null}
          <div className="row"><Button variant={com.joined ? "plain" : "primary"} pressed={com.joined} onClick={() => { void toggle(); }}>{com.role === "owner" ? "Owner" : com.joined ? "Joined" : "Join"}</Button></div>
          {com.rules ? <details><summary>Rules</summary><p style={{ whiteSpace: "pre-wrap" }}>{com.rules}</p></details> : null}
        </div>
      </div>
      {!com.joined && com.visibility === "private" ? <Empty title="This community is private" hint="Join to see its posts." />
        : posts.loading ? <div className="feed"><Skeleton /></div> : posts.error ? <ErrorState message={posts.error} onRetry={posts.reload} />
        : (posts.data ?? []).length === 0 ? <Empty title="No posts yet" hint="Posts shared into this community appear here." />
        : <div className="feed">{(posts.data ?? []).map((p) => <PostCard key={p.id} post={p} onChanged={posts.reload} />)}</div>}
    </>
  );
}
