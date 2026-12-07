import { useEffect, useState } from "react";
import { loadSession } from "./data/api";
import { useSession } from "./data/session";
import { AuthPage, ResetPage, VerifyPage } from "./pages/Auth";
import { Onboarding } from "./pages/Onboarding";
import { CommunitiesPage, CommunityPage } from "./pages/Communities";
import { Shell } from "./components/Shell";
import { Toasts, Empty, Button, Link } from "./components/ui";
import { FeedPage } from "./pages/Feed";
import { ExplorePage } from "./pages/Explore";
import { PostPage } from "./pages/PostPage";
import { ProfilePage } from "./pages/Profile";
import { AvatarStudio } from "./pages/AvatarStudio";
import { MessagesPage, ThreadPage } from "./pages/Messages";
import { NotificationsPage } from "./pages/Notifications";
import { SettingsPage } from "./pages/Settings";
import { useLocale } from "./lib/i18n";
import { matchRoute, navigate, useLocation } from "./lib/router";

const TITLES: Record<string, string> = { feed: "Home", explore: "Explore", notifications: "Alerts", messages: "Messages", thread: "Messages", profile: "Profile", avatar: "Avatar studio", post: "Post", settings: "Settings", communities: "Communities", community: "Community", notfound: "Not found" };

export function App() {
  useLocale();
  const path = useLocation();
  const m = matchRoute(path);
  const { status, me, error } = useSession();
  useEffect(() => { void loadSession().catch(() => undefined); }, []);
  useEffect(() => {
    document.title = m.name === "admin" ? "Stack & Chill admin" : `${TITLES[m.name] ?? "Stack & Chill"} · Stack & Chill`;
    // Move focus to the new view so keyboard and screen-reader users land at the top of the content.
    const main = document.getElementById("main");
    if (main) main.focus({ preventScroll: true });
  }, [m.name, m.params.techName, m.params.id]);

  if (m.name === "verify") return <VerifyPage />;
  if (m.name === "reset") return <ResetPage />;
  if (status === "loading") return <div className="auth"><p className="muted" role="status">Loading…</p></div>;
  if (status === "error") return <div className="auth"><Empty title="Couldn't connect to Stack & Chill" hint={error ?? "Check your connection and try again."} action={<Button variant="primary" onClick={() => { void loadSession().catch(() => undefined); }}>Try again</Button>} /></div>;
  if (status === "anon") return <AuthPage />;
  if (me && (!me.techName || !me.onboardingDone)) return <Onboarding />;
  if (m.name === "admin") return <AdminLoader section={m.params.section ?? "overview"} />;
  const title = TITLES[m.name] ?? "Stack & Chill";
  return (
    <Shell title={title}>
      {m.name === "feed" ? <FeedPage />
        : m.name === "explore" ? <ExplorePage />
        : m.name === "notifications" ? <NotificationsPage />
        : m.name === "messages" ? <MessagesPage />
        : m.name === "thread" ? <ThreadPage id={m.params.id ?? ""} />
        : m.name === "profile" ? <ProfilePage techName={m.params.techName ?? ""} />
        : m.name === "avatar" ? <AvatarStudio />
        : m.name === "post" ? <PostPage id={m.params.id ?? ""} />
        : m.name === "settings" ? <SettingsPage />
        : m.name === "communities" ? <CommunitiesPage />
        : m.name === "community" ? <CommunityPage slug={m.params.slug ?? ""} />
        : <Empty title="Page not found" hint="The link may be wrong or the page moved." action={<Button variant="primary" onClick={() => navigate("/")}>Go home</Button>} />}
    </Shell>
  );
}

/** The admin console is a separate chunk. If the server isn't in preview mode the chunk 404s and nothing admin-related loads. */
function AdminLoader({ section }: { section: string }) {
  const [Comp, setComp] = useState<null | ((p: { section: string }) => unknown)>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    import("./admin/admin-console").then((m) => { if (live) setComp(() => m.default); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  if (failed) return <div className="app" style={{ display: "grid", placeItems: "center" }}><Empty title="Admin isn't available" hint="The admin preview is switched off on this server. Administration needs sign-in, which isn't built yet." action={<Link to="/" className="btn btn-primary">Back to Stack & Chill</Link>} /><Toasts /></div>;
  if (!Comp) return <div className="app" style={{ display: "grid", placeItems: "center", minHeight: "60dvh" }}><p className="muted">Loading admin…</p></div>;
  return <><Comp section={section} /><Toasts /></>;
}
