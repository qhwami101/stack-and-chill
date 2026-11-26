import { useEffect, useState } from "react";
import { t } from "../lib/i18n";
import type { ReactNode } from "react";
import * as api from "../data/api";
import { Avatar } from "./Avatar";
import { FollowButton } from "./FollowButton";
import { Composer } from "./Composer";
import { Icon, Link, Toasts } from "./ui";
import { useLocation, navigate } from "../lib/router";
import { ui, useUi } from "../lib/store";
import { useAsync, useOnline } from "../lib/hooks";
import { useMe } from "../data/session";
import { connectRealtime } from "../data/realtime";
import type { InputEv, Ev } from "../lib/dom";

const NAV = [
  { to: "/", label: "Home", icon: "home" },
  { to: "/explore", label: "Explore", icon: "search" },
  { to: "/notifications", label: "Alerts", icon: "bell" },
  { to: "/messages", label: "Messages", icon: "chat" },
  { to: "/communities", label: "Communities", icon: "users" },
  { to: "/avatar", label: "Avatar", icon: "sparkle" },
  { to: "/settings", label: "Settings", icon: "settings" },
];

function isActive(path: string, to: string) {
  const p = path.split("?")[0] ?? "/";
  return to === "/" ? p === "/" : p === to || p.startsWith(`${to}/`);
}

export function Shell({ title, children }: { title: string; children: ReactNode }) {
  const path = useLocation();
  const { postsRev } = useUi();
  void postsRev; // re-render so unread badges refresh after reads/blocks
  const online = useOnline();
  const me = useMe();
  const counts = me?.unread ?? { notifications: 0, messages: 0 };
  const meName = me?.techName ?? "";
  useEffect(() => connectRealtime(), []);
  const profilePath = `/u/${meName}`;

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <nav className="rail" aria-label="Primary">
        <Link to="/" className="brand" label="Stack & Chill home"><span className="brand-mark"><Icon name="code" size={16} /></span><span>Stack & Chill</span></Link>
        {NAV.slice(0, 5).map((n) => (
          <Link key={n.to} to={n.to} className="nav" label={t(n.label)} current={isActive(path, n.to)}>
            <NavInner active={isActive(path, n.to)} icon={n.icon} label={t(n.label)} badge={n.to === "/notifications" ? counts.notifications : n.to === "/messages" ? counts.messages : 0} />
          </Link>
        ))}
        <Link to={profilePath} className="nav" label="Profile" current={path.startsWith("/u/")}><NavInner active={path.startsWith("/u/")} icon="user" label="Profile" badge={0} /></Link>
        {NAV.slice(5).map((n) => <Link key={n.to} to={n.to} className="nav" label={t(n.label)} current={isActive(path, n.to)}><NavInner active={isActive(path, n.to)} icon={n.icon} label={t(n.label)} badge={0} /></Link>)}
        <div className="compose-cta"><button type="button" className="btn btn-primary" style={{ width: "100%" }} onClick={() => ui.openComposer()} aria-label={t("New post")}><Icon name="plus" size={18} /><span className="nav-label">Post</span></button></div>
      </nav>

      <div className="main" id="main" tabIndex={-1}>
        <header className="topbar">
          <h1>{title}</h1>
          <Link to="/messages" className="icon-btn" label={`Messages${counts.messages ? `, ${counts.messages} unread` : ""}`}><Icon name="chat" /></Link>
        </header>
        {!online ? <div className="proto-banner" role="status">You're offline. Changes can't be saved until you reconnect.</div> : null}
        <div className="col">{children}</div>
      </div>

      <aside className="aside" aria-label="Discover"><AsideContent /></aside>

      <nav className="tabbar" aria-label="Primary">
        <TabLink to="/" label={t("Home")} icon="home" path={path} />
        <TabLink to="/explore" label={t("Explore")} icon="search" path={path} />
        <button type="button" className="tab-compose" onClick={() => ui.openComposer()} aria-label={t("New post")}><Icon name="plus" size={24} /></button>
        <TabLink to="/notifications" label={t("Alerts")} icon="bell" path={path} badge={counts.notifications} />
        <TabLink to={profilePath} label={t("Profile")} icon="user" path={path} match={(p) => p.startsWith("/u/")} />
      </nav>
      <Composer />
      <Toasts />
    </div>
  );
}

function NavInner({ active, icon, label, badge }: { active: boolean; icon: string; label: string; badge: number }) {
  return (
    <>
      <Icon name={icon} size={22} fill={false} />
      <span className="nav-label" style={active ? { fontWeight: 700 } : undefined}>{label}</span>
      {badge ? <span className="dot" aria-hidden="true">{badge > 9 ? "9+" : badge}</span> : null}
    </>
  );
}

function TabLink({ to, label, icon, path, badge = 0, match }: { to: string; label: string; icon: string; path: string; badge?: number; match?: (p: string) => boolean }) {
  const active = match ? match(path) : isActive(path, to);
  return (
    <a href={to} className="tab" aria-current={active ? "page" : undefined} aria-label={badge ? `${label}, ${badge} unread` : label} onClick={(e: Ev) => { if (e.metaKey || e.ctrlKey || e.button !== 0) return; e.preventDefault(); navigate(to); }}>
      <Icon name={icon} size={22} /><span>{label}</span>
      {badge ? <span className="dot" aria-hidden="true">{badge > 9 ? "9+" : badge}</span> : null}
    </a>
  );
}

function AsideContent() {
  const [q, setQ] = useState("");
  const { postsRev } = useUi();
  const who = useAsync(() => api.suggestUsers().then((u) => u.slice(0, 3)), [postsRev]);
  const trendQ = useAsync(() => api.trendingTags().then((t) => t.slice(0, 5)), [postsRev]);
  const trends = trendQ.data ?? [];
  return (
    <>
      <form className="search" role="search" onSubmit={(e: Ev) => { e.preventDefault(); if (q.trim()) navigate(`/explore?q=${encodeURIComponent(q.trim())}`); }}>
        <Icon name="search" size={18} />
        <label className="sr" htmlFor="aside-q">Search Stack & Chill</label>
        <input id="aside-q" className="input" placeholder="Search people, code, tags" value={q} onChange={(e: InputEv) => setQ(e.target.value)} />
      </form>
      <section className="panel" aria-labelledby="tr-h">
        <h2 id="tr-h" className="section-title">Trending this week</h2>
        {trends.length === 0 ? <p className="muted">Nothing yet.</p> : trends.map((t) => (
          <Link key={t.tag} to={`/explore?q=${encodeURIComponent("#" + t.tag)}`} className="list-row"><span className="grow"><b>#{t.tag}</b><span className="muted">{t.posts} {t.posts === 1 ? "post" : "posts"}</span></span></Link>
        ))}
      </section>
      <section className="panel" aria-labelledby="wf-h">
        <h2 id="wf-h" className="section-title">People to follow</h2>
        {who.loading ? <p className="muted">Loading…</p> : who.error ? <p className="hint bad">{who.error}</p> : (who.data ?? []).length === 0 ? <p className="muted">You're following everyone here.</p> : (who.data ?? []).map((u) => (
          <div className="list-row" key={u.id}>
            <Link to={`/u/${u.techName}`} label={u.techName}><Avatar cfg={u.avatar} size={40} /></Link>
            <Link to={`/u/${u.techName}`} className="grow"><b>{u.displayName}</b><span className="muted">@{u.techName}</span></Link>
            <FollowButton user={u} />
          </div>
        ))}
      </section>
    </>
  );
}
