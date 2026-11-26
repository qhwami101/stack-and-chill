import { useState } from "react";
import * as api from "../data/api";
import { Avatar } from "../components/Avatar";
import { FollowButton } from "../components/FollowButton";
import { PostCard } from "../components/PostCard";
import { Button, Empty, ErrorState, Icon, IconButton, Link, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { compact, safeHref } from "../lib/format";
import { copyText } from "../lib/download";
import { navigate } from "../lib/router";
import { ui } from "../lib/store";

export function ProfilePage({ techName }: { techName: string }) {
  const u = useAsync(() => api.getUserByTechName(techName), [techName]);
  const [tab, setTab] = useState<"posts" | "code" | "projects">("posts");
  const posts = useAsync(() => (u.data ? api.listPostsBy(u.data.id, tab === "posts" ? undefined : tab === "code" ? "code" : "project").then((p) => p.items) : Promise.resolve([])), [u.data?.id, tab]);
  const [menu, setMenu] = useState(false);

  if (u.loading) return <div className="feed"><Skeleton lines={4} /></div>;
  if (u.error) return <ErrorState message={u.error} onRetry={u.reload} />;
  const user = u.data;
  if (!user) return <Empty title={`@${techName} isn't available`} hint="This Tech Name doesn't exist, or you've blocked it." action={<Button onClick={() => navigate("/explore")}>Find people</Button>} />;
  const mine = user.isMe;

  async function message() {
    try { const c = await api.openConversation(user!.id); navigate(`/messages/${c.id}`); } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't open chat", "bad"); }
  }
  async function shareProfile() { setMenu(false); ui.toast((await copyText(`${location.origin}/u/${user!.techName}`)) ? "Profile link copied" : "Couldn't copy the link", "good"); }
  async function reportUser() { setMenu(false); try { await api.report("user", user!.id, "other", "Reported from profile"); ui.toast("Report sent. Moderators will review it.", "good"); } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't report", "bad"); } }
  async function block() { setMenu(false); try { await api.setBlock(user!.id, true); ui.toast(`Blocked @${user!.techName}`, "good"); ui.bumpPosts(); navigate("/"); } catch (e) { ui.toast(e instanceof Error ? e.message : "Couldn't block", "bad"); } }

  return (
    <article className="profile">
      <div className="feed" style={{ marginBottom: "var(--s-3)" }}>
        <div className="cover" aria-hidden="true" />
        <div className="profile-head">
          <div className="profile-top">
            <Avatar cfg={user.avatar} size={88} animate mood="happy" />
            <div className="row" style={{ position: "relative" }}>
              {mine ? <><Link to="/avatar" className="btn btn-tinted btn-sm">Edit avatar</Link><Link to="/settings" className="btn btn-sm">Edit profile</Link></> : <><FollowButton user={user} /><Button size="sm" onClick={message}><Icon name="chat" size={16} />Message</Button></>}
              <IconButton name="more" label="Profile actions" onClick={() => setMenu(!menu)} />
              {menu ? <div className="menu" role="menu">
                <button type="button" role="menuitem" onClick={shareProfile}><Icon name="link" size={18} />Copy profile link</button>
                {!mine ? <button type="button" role="menuitem" onClick={reportUser}><Icon name="flag" size={18} />Report profile</button> : null}
                {!mine ? <button type="button" role="menuitem" className="danger" onClick={block}><Icon name="lock" size={18} />Block</button> : null}
              </div> : null}
            </div>
          </div>
          <div><h1>{user.displayName}{user.verified ? <span className="badge" role="img" aria-label="Verified"><Icon name="check" size={11} /></span> : null}{user.bot ? <span className="sim-pill" title="Automated account">Bot</span> : null}{user.virtual ? <span className="sim-pill" title="Admin-created test account">Simulated</span> : null}</h1><p className="muted">@{user.techName}{user.location ? ` · ${user.location}` : ""} · Joined {new Date(user.joined).toLocaleDateString("en", { month: "short", year: "numeric" })}</p></div>
          <p>{user.bio}</p>
          <div className="stats"><span><b>{compact(user.following)}</b> <span className="muted">following</span></span><span><b>{compact(user.followers)}</b> <span className="muted">followers</span></span></div>
          {user.skills.length ? <div><h2 className="section-title">Skills</h2><div className="pills">{user.skills.map((s) => <span className="pill" key={s}>{s}</span>)}</div></div> : null}
          {user.languages.length ? <div><h2 className="section-title">Languages</h2><div className="pills">{user.languages.map((s) => <span className="pill mono" key={s}>{s}</span>)}</div></div> : null}
          {user.learning.length ? <div><h2 className="section-title">Learning now</h2><div className="pills">{user.learning.map((s) => <span className="pill" key={s}>{s}</span>)}</div></div> : null}
          {user.links.length ? <div className="pills">{user.links.map((l) => { const h = safeHref(l.url); return h ? <a key={l.url} className="pill" style={{ color: "var(--accent-text)" }} href={h} target="_blank" rel="noopener noreferrer nofollow ugc">{l.label}</a> : null; })}</div> : null}
        </div>
      </div>
      <div className="chips" role="tablist" aria-label="Profile sections">
        {(["posts", "code", "projects"] as const).map((t) => <button key={t} type="button" role="tab" className="chip" aria-selected={tab === t} onClick={() => setTab(t)}>{t === "posts" ? "Posts" : t === "code" ? "Code snippets" : "Projects"}</button>)}
      </div>
      {posts.loading ? <div className="feed"><Skeleton /></div> : posts.error ? <ErrorState message={posts.error} onRetry={posts.reload} />
        : (posts.data ?? []).length === 0 ? <Empty title="Nothing here yet" hint={mine ? "Share something and it will show up here." : `@${user.techName} hasn't shared anything in this section.`} />
        : <div className="feed">{(posts.data ?? []).map((p) => <PostCard key={p.id} post={p} onChanged={posts.reload} />)}</div>}
    </article>
  );
}
