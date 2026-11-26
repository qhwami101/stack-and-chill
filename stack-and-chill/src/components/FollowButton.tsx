import { useState } from "react";
import type { User } from "../data/types";
import * as api from "../data/api";
import { ui } from "../lib/store";
import { Button } from "./ui";

export function FollowButton({ user, onChange }: { user: User; onChange?: (u: User) => void }) {
  const [u, setU] = useState(user);
  const [busy, setBusy] = useState(false);
  if (u.isMe) return null;
  async function toggle() {
    const before = u;
    const on = !u.followedByMe;
    const optimistic = { ...u, followedByMe: on, followers: u.followers + (on ? 1 : -1) };
    setU(optimistic); onChange?.(optimistic); setBusy(true);
    try { const real = await api.setFollow(u.id, on); setU(real); onChange?.(real); ui.bumpPosts(); }
    catch (e) { setU(before); onChange?.(before); ui.toast(e instanceof Error && e.message !== "Network request failed" ? e.message : `Couldn't ${on ? "follow" : "unfollow"} @${u.techName}.`, "bad", { label: "Retry", run: () => { void toggle(); } }); }
    finally { setBusy(false); }
  }
  return <Button size="sm" variant={u.followedByMe ? "plain" : "primary"} pressed={u.followedByMe} onClick={toggle} busy={busy} label={`${u.followedByMe ? "Unfollow" : "Follow"} ${u.techName}`}>{u.followedByMe ? "Following" : "Follow"}</Button>;
}
