import * as api from "../data/api";
import { t } from "../lib/i18n";
import { Avatar } from "../components/Avatar";
import { Button, Empty, ErrorState, Icon, Skeleton } from "../components/ui";
import { useAsync } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { navigate } from "../lib/router";
import { onRealtime } from "../data/realtime";
import { useEffect } from "react";

const ICON: Record<string, string> = { follow: "user", reaction: "code", comment: "comment", mention: "tag", announcement: "bell", moderation: "shield" };

export function NotificationsPage() {
  const list = useAsync(() => api.listNotifications(), []);
  useEffect(() => onRealtime((e) => { if (e.type === "notification") list.reload(); }), [list]);
  const unread = (list.data ?? []).filter((n) => !n.read).length;
  async function markAll() { await api.markNotificationsRead("all"); list.reload(); }
  async function open(n: { id: string; postId?: string; actor?: { techName: string } }) {
    await api.markNotificationsRead([n.id]).catch(() => undefined); list.reload();
    if (n.postId) navigate(`/post/${n.postId}`); else if (n.actor) navigate(`/u/${n.actor.techName}`);
  }
  return (
    <>
      <h1 className="page-title">{t("Alerts")}</h1>
      <div className="row" style={{ padding: "0 var(--s-4) var(--s-2)" }}><span className="hint spacer">{unread ? `${unread} unread` : "All caught up"}</span><Button size="sm" onClick={markAll} disabled={!unread}>Mark all read</Button></div>
      {list.loading && !list.data ? <div className="feed"><Skeleton lines={1} /><Skeleton lines={1} /></div> : list.error ? <ErrorState message={list.error} onRetry={list.reload} />
        : (list.data ?? []).length === 0 ? <Empty title="No alerts yet" hint="Follows, reactions, replies and mentions show up here." />
        : <div className="feed" style={{ padding: "0 var(--s-4)" }}>{(list.data ?? []).map((n) => {
          const u = n.actor;
          return (
            <button key={n.id} type="button" className="list-row" style={{ width: "100%", border: 0, background: "transparent", textAlign: "left" }} onClick={() => void open(n)} aria-label={`${n.read ? "" : "Unread: "}${u ? `@${u.techName} ` : ""}${n.text}`}>
              {u ? <Avatar cfg={u.avatar} size={44} /> : <span className="badge" style={{ width: 44, height: 44 }}><Icon name={ICON[n.kind] ?? "bell"} size={20} /></span>}
              <span className="grow" style={{ whiteSpace: "normal" }}><b style={{ display: "inline" }}>{u ? `@${u.techName} ` : ""}</b>{n.text}<span className="muted" style={{ display: "block" }}>{timeAgo(n.at)}</span></span>
              {!n.read ? <span className="dot" style={{ position: "static", minWidth: 10, height: 10, padding: 0 }} aria-hidden="true" /> : null}
            </button>
          );
        })}</div>}
    </>
  );
}
