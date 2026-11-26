import { useState } from "react";
import * as api from "../data/api";
import type { Comment } from "../data/types";
import { Avatar } from "../components/Avatar";
import { PostCard } from "../components/PostCard";
import { RichText } from "../components/RichText";
import { Button, Empty, ErrorState, IconButton, Link, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { ui } from "../lib/store";
import { navigate } from "../lib/router";
import type { InputEv } from "../lib/dom";

export function PostPage({ id }: { id: string }) {
  const post = useAsync(() => api.getPost(id), [id]);
  const comments = useAsync(() => api.listComments(id), [id]);
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    try {
      const c = await api.addComment(id, text, replyTo?.id ?? null);
      comments.set([...(comments.data ?? []), c]); setText(""); setReplyTo(null);
    } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't comment", "bad"); } finally { setBusy(false); }
  }

  if (post.loading) return <div className="feed"><Skeleton /></div>;
  if (post.error) return <ErrorState message={post.error} onRetry={post.reload} />;
  if (!post.data) return <Empty title="This post isn't available" hint="It may have been deleted, or its author blocked." action={<Button onClick={() => navigate("/")}>Back to Home</Button>} />;
  const list = comments.data ?? [];
  const top = list.filter((c) => c.parentId === null);
  const render = (c: Comment, depth: number) => {
    const u = c.author;
    return (
      <div key={c.id} style={{ paddingLeft: depth ? "var(--s-8)" : 0 }}>
        <div className="list-row" style={{ alignItems: "flex-start" }}>
          <Link to={`/u/${u.techName}`} label={u.techName}><Avatar cfg={u.avatar} size={36} /></Link>
          <div className="grow" style={{ whiteSpace: "normal" }}>
            <div><b style={{ display: "inline" }}>@{u.techName}</b> <span className="muted" style={{ display: "inline" }}>{timeAgo(c.createdAt)}</span></div>
            <p style={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}><RichText text={c.body} /></p>
            <span className="row">{depth === 0 ? <button type="button" className="chip" onClick={() => setReplyTo(c)}>Reply</button> : null}
              {c.mine ? <button type="button" className="chip" onClick={() => { void api.deleteComment(c.id).then(() => comments.reload(), (e: unknown) => ui.toast(e instanceof Error ? e.message : "Couldn't delete", "bad")); }}>Delete</button>
                : <button type="button" className="chip" onClick={() => { void api.report("comment", c.id, "abuse").then(() => ui.toast("Report sent. Moderators will review it.", "good"), (e: unknown) => ui.toast(e instanceof Error ? e.message : "Couldn't report", "bad")); }}>Report</button>}</span>
          </div>
        </div>
        {list.filter((r) => r.parentId === c.id).map((r) => render(r, depth + 1))}
      </div>
    );
  };
  return (
    <>
      <div className="row" style={{ padding: "var(--s-3) var(--s-2)" }}><IconButton name="back" label="Back" onClick={() => (history.length > 1 ? history.back() : navigate("/"))} /><h1 className="page-title" style={{ display: "block", padding: 0, fontSize: "var(--fs-title3)" }}>Post</h1></div>
      <div className="feed"><PostCard post={post.data} detail /></div>
      <section className="panel" style={{ margin: "var(--s-3) var(--s-4)" }} aria-label="Comments">
        <h2 className="section-title">Comments ({list.length})</h2>
        {comments.loading ? <Skeleton lines={2} /> : comments.error ? <ErrorState message={comments.error} onRetry={comments.reload} /> : top.length === 0 ? <p className="muted">No comments yet. Start the conversation.</p> : top.map((c) => render(c, 0))}
        <div className="stack-form" style={{ marginTop: "var(--s-4)" }}>
          {replyTo ? <p className="hint">Replying to a comment. <button type="button" className="toast-act" style={{ color: "var(--accent-text)" }} onClick={() => setReplyTo(null)}>Cancel</button></p> : null}
          <div className="field"><label htmlFor="cm">Add a comment</label><textarea id="cm" className="textarea" rows={2} maxLength={1000} value={text} onChange={(e: InputEv) => setText(e.target.value)} /></div>
          <div className="row"><span className="hint spacer">{1000 - text.length} left</span><Button variant="primary" onClick={send} busy={busy} disabled={!text.trim()}>Comment</Button></div>
        </div>
      </section>
    </>
  );
}
