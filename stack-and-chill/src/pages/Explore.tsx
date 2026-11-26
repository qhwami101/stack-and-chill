import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import { Avatar } from "../components/Avatar";
import { FollowButton } from "../components/FollowButton";
import { PostCard } from "../components/PostCard";
import { Empty, ErrorState, Icon, Link, Skeleton } from "../components/ui";
import { useAsync, useDebounced } from "../lib/hooks";
import { navigate, useLocation } from "../lib/router";
import type { InputEv } from "../lib/dom";

const TYPES: { id: api.SearchType; label: string }[] = [{ id: "all", label: "All" }, { id: "users", label: "People" }, { id: "posts", label: "Posts" }, { id: "code", label: "Code" }, { id: "tags", label: "Tags" }, { id: "communities", label: "Communities" }];

export function ExplorePage() {
  const loc = useLocation();
  const urlQ = new URLSearchParams(loc.split("?")[1] ?? "").get("q") ?? "";
  const [q, setQ] = useState(urlQ);
  const [type, setType] = useState<api.SearchType>("all");
  const recentQ = useAsync(() => api.recentSearches(), [urlQ]);
  const recent = recentQ.data ?? [];
  useEffect(() => setQ(urlQ), [urlQ]);
  const term = useDebounced(q.trim(), 250);
  const res = useAsync(() => (term.length >= 2 ? api.search(term, type) : Promise.resolve(null)), [term, type]);
  const trendQ = useAsync(() => api.trendingTags().then((t) => t.slice(0, 8)), []);
  const trends = trendQ.data ?? [];

  function commit(v: string) {
    const t = v.trim();
    if (t.length < 2) return;
    void api.search(t, "all", true).catch(() => undefined); // record=1 stores it in the server-side recent list
    navigate(`/explore?q=${encodeURIComponent(t)}`, { replace: true });
  }
  const searching = term.length >= 2;
  const r = res.data;
  const nothing = r && r.users.length === 0 && r.posts.length === 0 && r.tags.length === 0 && r.communities.length === 0;

  return (
    <>
      <h1 className="page-title">{t("Explore")}</h1>
      <form className="search" role="search" style={{ padding: "var(--s-2) var(--s-4)" }} onSubmit={(e: InputEv) => { e.preventDefault(); commit(q); }}>
        <Icon name="search" size={18} />
        <label className="sr" htmlFor="q">Search</label>
        <input id="q" className="input" type="search" placeholder="Search Tech Names, code, #tags" value={q} onChange={(e: InputEv) => setQ(e.target.value)} autoComplete="off" />
      </form>
      {searching ? <div className="chips" role="tablist" aria-label="Result type">{TYPES.map((t) => <button key={t.id} type="button" role="tab" className="chip" aria-selected={type === t.id} onClick={() => setType(t.id)}>{t.label}</button>)}</div> : null}
      {!searching ? (
        <div style={{ padding: "0 var(--s-4)" }}>
          {recent.length ? <section className="panel"><div className="row"><h2 className="section-title spacer">Recent</h2><button type="button" className="chip" onClick={() => { void api.clearRecentSearches().then(recentQ.reload); }}>Clear</button></div>
            <div className="pills">{recent.map((x) => <button key={x} type="button" className="chip" onClick={() => { setQ(x); commit(x); }}>{x}</button>)}</div></section> : null}
          <section className="panel"><h2 className="section-title">Trending tags this week</h2>
            {trends.map((t) => <Link key={t.tag} to={`/explore?q=${encodeURIComponent("#" + t.tag)}`} className="list-row"><span className="grow"><b>#{t.tag}</b><span className="muted">{t.posts} {t.posts === 1 ? "post" : "posts"}</span></span></Link>)}</section>
        </div>
      ) : res.loading && !r ? <div className="feed"><Skeleton /><Skeleton /></div>
        : res.error ? <ErrorState message={res.error} onRetry={res.reload} />
        : nothing ? <Empty title={`No results for “${term}”`} hint="Check the spelling, or try a skill, language or tag." />
        : r ? (
          <div style={{ display: "grid", gap: "var(--s-3)" }}>
            {r.users.length ? <section className="panel" style={{ margin: "0 var(--s-4)" }}><h2 className="section-title">People</h2>
              {r.users.map((u) => <div className="list-row" key={u.id}><Link to={`/u/${u.techName}`} label={u.techName}><Avatar cfg={u.avatar} size={44} /></Link><Link to={`/u/${u.techName}`} className="grow"><b>{u.displayName}</b><span className="muted">@{u.techName} · {u.skills.slice(0, 2).join(", ")}</span></Link><FollowButton user={u} /></div>)}</section> : null}
            {r.tags.length ? <div className="chips">{r.tags.map((t) => <Link key={t.tag} to={`/explore?q=${encodeURIComponent("#" + t.tag)}`} className="chip">#{t.tag} · {t.posts}</Link>)}</div> : null}
            {r.communities.length ? <section className="panel" style={{ margin: "0 var(--s-4)" }}><h2 className="section-title">Communities</h2>{r.communities.map((c) => <Link key={c.id} to={`/c/${c.slug}`} className="list-row"><span className="grow"><b>{c.name}</b><span className="muted">{c.members} {c.members === 1 ? "member" : "members"} · {c.description.slice(0, 80)}</span></span></Link>)}</section> : null}
            {r.posts.length ? <div className="feed">{r.posts.map((p) => <PostCard key={p.id} post={p} />)}</div> : null}
          </div>
        ) : null}
    </>
  );
}
