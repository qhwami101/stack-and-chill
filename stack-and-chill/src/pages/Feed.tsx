import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../lib/i18n";
import * as api from "../data/api";
import type { FeedFilter, Post } from "../data/types";
import { PostCard } from "../components/PostCard";
import { Button, Empty, ErrorState, Skeleton } from "../components/ui";
import { ui, useUi } from "../lib/store";
import { useNearViewport } from "../lib/hooks";

const FILTERS: { id: FeedFilter; label: string }[] = [
  { id: "for-you", label: "For you" }, { id: "following", label: "Following" }, { id: "latest", label: "Latest" },
  { id: "code", label: "Code" }, { id: "memes", label: "Memes" }, { id: "projects", label: "Projects" }, { id: "questions", label: "Questions" }, { id: "tutorials", label: "Tutorials" },
];

export function FeedList({ filter }: { filter: FeedFilter }) {
  const { postsRev } = useUi();
  const [items, setItems] = useState<Post[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const gen = useRef(0);

  const load = useCallback(async (cursor: string | null) => {
    const my = ++gen.current;
    if (cursor === null) setState("loading"); else setMore(true);
    try {
      const page = await api.listFeed(filter, cursor);
      if (my !== gen.current) return; // a newer request (filter change) superseded this one
      setItems((cur) => (cursor === null ? page.items : [...cur, ...page.items.filter((p) => !cur.some((c) => c.id === p.id))]));
      setNext(page.next); setState("ready");
    } catch (e) {
      if (my !== gen.current) return;
      if (cursor === null) { setError(e instanceof Error ? e.message : "Couldn't load the feed"); setState("error"); }
      else ui.toast("Couldn't load more posts.", "bad", { label: "Retry", run: () => { void load(cursor); } });
    } finally { if (my === gen.current) setMore(false); }
  }, [filter]);

  useEffect(() => { void load(null); }, [load, postsRev]);
  const sentinel = useNearViewport(() => { if (next && !more) void load(next); }, state === "ready" && !!next);

  if (state === "loading") return <div className="feed" aria-busy="true" aria-label="Loading posts"><Skeleton lines={3} /><Skeleton lines={2} /><Skeleton lines={3} /></div>;
  if (state === "error") return <div className="feed"><ErrorState message={error} onRetry={() => void load(null)} /></div>;
  if (items.length === 0) return <div className="feed"><Empty title={filter === "following" ? "Follow people to fill this feed" : "Nothing here yet"} hint={filter === "following" ? "Posts from people you follow show up here." : "Be the first to share something in this category."} action={<Button variant="primary" onClick={() => ui.openComposer(filter === "code" ? "code" : filter === "memes" ? "meme" : "text")}>Write a post</Button>} /></div>;
  return (
    <div className="feed">
      {items.map((p) => <PostCard key={p.id} post={p} onChanged={() => void load(null)} />)}
      <div ref={sentinel} className="more-row">{more ? <Skeleton lines={2} /> : next ? <Button variant="tinted" onClick={() => void load(next)}>Load more</Button> : <span className="muted">You're all caught up</span>}</div>
    </div>
  );
}

export function FeedPage() {
  const [filter, setFilter] = useState<FeedFilter>("for-you");
  return (
    <>
      <h1 className="page-title">{t("Home")}</h1>
      <div className="chips" role="tablist" aria-label="Feed filter">
        {FILTERS.map((f) => <button key={f.id} type="button" role="tab" className="chip" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
      </div>
      {(filter === "for-you" || filter === "latest") && <p className="hint" style={{ padding: "0 var(--s-4) var(--s-2)" }}>{filter === "latest" ? "Strictly newest first." : "Ranked by reactions and replies, newer posts first."}</p>}
      <FeedList filter={filter} />
    </>
  );
}
