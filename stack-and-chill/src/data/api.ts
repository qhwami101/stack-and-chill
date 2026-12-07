import type { AvatarConfig, ChatMessage, Comment, Community, CommunityLite, Conversation, FeedFilter, MediaItem, Me, NotificationItem, Page, Post, PostKind, ReactionKind, User, UserLite } from "./types";
import { getMe, setMe, setPublicConfig, setSessionError, setSessionLoading } from "./session";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export class ApiError extends Error {
  constructor(message: string, public readonly code: string, public readonly status: number, public readonly accounts?: string[]) {
    super(message);
    this.name = "ApiError";
  }
}

interface ApiFailure { error?: { message?: unknown; code?: unknown; accounts?: unknown } }
function parseError(status: number, payload: unknown): ApiError {
  const failure = typeof payload === "object" && payload !== null ? payload as ApiFailure : {};
  const detail = failure.error;
  const message = typeof detail?.message === "string" ? detail.message : `Request failed (${status}).`;
  const code = typeof detail?.code === "string" ? detail.code : "request_failed";
  const accounts = Array.isArray(detail?.accounts)
    ? detail.accounts.filter((account): account is string => typeof account === "string")
    : undefined;
  return new ApiError(message, code, status, accounts);
}

export async function call<T = void>(method: HttpMethod, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers = new Headers();
  if (body !== undefined) headers.set("Content-Type", "application/json");
  if (method !== "GET") {
    const csrf = getMe()?.csrf;
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }
  const response = await fetch(path, {
    method,
    headers,
    credentials: "same-origin",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let payload: unknown;
  try { payload = text.length ? JSON.parse(text) as unknown : null; }
  catch { throw new Error(`The server returned an invalid response (${response.status}).`); }
  if (!response.ok) throw parseError(response.status, payload);
  return payload as T;
}

async function upload<T>(path: string, file: File, alt: string, forMessage: boolean, onProgress?: (fraction: number) => void): Promise<T> {
  const query = new URLSearchParams({ alt, ...(forMessage ? { for: "message" } : {}) });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${path}?${query}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    const csrf = getMe()?.csrf;
    if (csrf) xhr.setRequestHeader("X-CSRF-Token", csrf);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.(event.total === 0 ? 0 : event.loaded / event.total);
    };
    xhr.onerror = () => reject(new Error("The upload could not reach the server."));
    xhr.onabort = () => reject(new Error("The upload was cancelled."));
    xhr.onload = () => {
      let payload: unknown;
      try { payload = xhr.responseText ? JSON.parse(xhr.responseText) as unknown : null; }
      catch { reject(new Error(`The server returned an invalid response (${xhr.status}).`)); return; }
      if (xhr.status < 200 || xhr.status >= 300) { reject(parseError(xhr.status, payload)); return; }
      resolve(payload as T);
    };
    xhr.send(file);
  });
}

export interface NewPost {
  kind: PostKind;
  body: string;
  tags: string[];
  visibility?: "public" | "followers";
  community?: string;
  mediaIds?: string[];
  code?: { title: string; language: string; source: string; description?: string };
  project?: { name: string; summary: string; stack: string[]; repo?: string };
  link?: { url: string; title: string };
  meme?: { alt: string; panels: { caption: string; mood: "calm" | "panic" | "smug" | "tired" }[] };
}

export type SearchType = "all" | "users" | "posts" | "code" | "tags" | "communities";
export const REPORT_REASONS = ["spam", "abuse", "misinformation", "malicious-code", "impersonation", "other"] as const;
export interface SearchResults {
  users: User[];
  posts: Post[];
  tags: { tag: string; posts: number }[];
  communities: CommunityLite[];
}

export async function loadSession(): Promise<Me | null> {
  setSessionLoading();
  try {
    const result = await call<{ me: Me | null; settings: Record<string, unknown>; flags: Record<string, boolean>; categories: { id: string; slug: string; name: string }[] }>("GET", "/api/me");
    setPublicConfig({ settings: result.settings, flags: result.flags, categories: result.categories });
    setMe(result.me);
    return result.me;
  } catch (error) {
    setSessionError(error instanceof Error ? error.message : "Couldn't load your session.");
    throw error;
  }
}

export async function register(email: string, password: string) {
  return call<{ pendingVerification: boolean }>("POST", "/api/auth/register", { email, password });
}
export async function login(email: string, password: string, techName?: string) {
  const result = await call<{ me: Me }>("POST", "/api/auth/login", { email, password, ...(techName ? { techName } : {}) });
  setMe(result.me);
  return result;
}
export async function logout() {
  const result = await call<{ ok: true }>("POST", "/api/auth/logout");
  setMe(null);
  return result;
}
export const forgotPassword = (email: string) => call<{ ok: true }>("POST", "/api/auth/forgot", { email });
export const resetPassword = (token: string, password: string) => call<{ ok: true }>("POST", "/api/auth/reset", { token, password });
export async function verifyEmail(token: string) {
  const result = await call<{ ok: true }>("POST", "/api/auth/verify", { token });
  await loadSession();
  return result;
}
export const changePassword = (currentPassword: string, newPassword: string) => call<{ ok: true }>("POST", "/api/auth/change-password", { currentPassword, newPassword });

export const checkTechName = (name: string, signal?: AbortSignal) =>
  call<{ ok: boolean; reason?: string }>("GET", `/api/tech-names/check?${new URLSearchParams({ name })}`, undefined, signal);
export const claimTechName = (techName: string) => call<{ techName: string }>("PUT", "/api/me/tech-name", { techName });
export const getUserByTechName = (name: string) => call<User>("GET", `/api/users/by-name/${encodeURIComponent(name)}`);
export const getMyProfile = () => call<User>("GET", "/api/me/profile");
export const updateProfile = (profile: Partial<Pick<User, "displayName" | "bio" | "location" | "experience" | "skills" | "languages" | "technologies" | "interests" | "learning" | "career" | "links">>) =>
  call<User>("PUT", "/api/me/profile", profile);
export const setOnboarding = (step: number, complete = false) => call<{ step: number; done: boolean }>("PUT", "/api/me/onboarding", { step, complete });

export const getAvatar = () => call<AvatarConfig>("GET", "/api/me/avatar");
export const saveAvatar = (avatar: AvatarConfig) => call<AvatarConfig>("PUT", "/api/me/avatar", avatar);
export async function uploadAvatarPhoto(file: File) {
  return upload<AvatarConfig>("/api/me/avatar/photo", file, "", false);
}
export const removeAvatarPhoto = () => call<AvatarConfig>("DELETE", "/api/me/avatar/photo");
export const listAvatarPresets = () => call<{ id: string; name: string; config: AvatarConfig }[]>("GET", "/api/me/avatar/presets");
export const addAvatarPreset = (name: string, config: AvatarConfig) => call<{ id: string; name: string; config: AvatarConfig }>("POST", "/api/me/avatar/presets", { name, config });
export const deleteAvatarPreset = (id: string) => call<{ ok: true }>("DELETE", `/api/me/avatar/presets/${encodeURIComponent(id)}`);

export const listFeed = (filter: FeedFilter, cursor?: string | null) =>
  call<Page<Post>>("GET", `/api/feed?${new URLSearchParams({ filter, ...(cursor ? { cursor } : {}) })}`);
export const listPostsBy = (userId: string, kind?: PostKind) =>
  call<Page<Post>>("GET", `/api/users/${encodeURIComponent(userId)}/posts?${new URLSearchParams(kind ? { kind } : {})}`);
export const getPost = (id: string) => call<Post>("GET", `/api/posts/${encodeURIComponent(id)}`);
export const createPost = (post: NewPost) => call<Post>("POST", "/api/posts", post);
export const updatePost = (id: string, patch: { body?: string; tags?: string[]; code?: Partial<Post["code"]>; project?: Partial<Post["project"]> }) =>
  call<Post>("PATCH", `/api/posts/${encodeURIComponent(id)}`, patch);
export const deletePost = (id: string) => call<{ ok: true }>("DELETE", `/api/posts/${encodeURIComponent(id)}`);
export const react = (id: string, kind: ReactionKind) => call<Post>("PUT", `/api/posts/${encodeURIComponent(id)}/reaction`, { kind });
export const setBookmark = (id: string, on: boolean) => call<{ ok: true }>(on ? "PUT" : "DELETE", `/api/posts/${encodeURIComponent(id)}/bookmark`);
export const repost = (id: string, on: boolean) => call<Post>(on ? "PUT" : "DELETE", `/api/posts/${encodeURIComponent(id)}/repost`, on ? {} : undefined);
export const listComments = (id: string) => call<Comment[]>("GET", `/api/posts/${encodeURIComponent(id)}/comments`);
export const addComment = (id: string, body: string, parentId: string | null) =>
  call<Comment>("POST", `/api/posts/${encodeURIComponent(id)}/comments`, { body, parentId });
export const deleteComment = (id: string) => call<{ ok: true }>("DELETE", `/api/comments/${encodeURIComponent(id)}`);
export const report = (targetType: "post" | "comment" | "user" | "message", targetId: string, reason: string, details = "") =>
  call<{ id: string }>("POST", "/api/reports", { targetType, targetId, reason, details });
export const getDraft = (kind: PostKind) => call<{ payload: Record<string, unknown>; updatedAt: string } | null>("GET", `/api/drafts/${encodeURIComponent(kind)}`);
export const saveDraft = (kind: PostKind, payload: unknown) => call<{ ok: true }>("PUT", `/api/drafts/${encodeURIComponent(kind)}`, payload);
export const deleteDraft = (kind: PostKind) => call<{ ok: true }>("DELETE", `/api/drafts/${encodeURIComponent(kind)}`);

export const uploadImage = (file: File, alt: string, onProgress?: (fraction: number) => void) => upload<MediaItem>("/api/uploads", file, alt, false, onProgress);
export const uploadChatImage = (file: File) => upload<MediaItem>("/api/uploads", file, "", true);
export const removeUpload = (id: string) => call<{ ok: true }>("DELETE", `/api/uploads/${encodeURIComponent(id)}`);
export const search = (query: string, type: SearchType = "all", record = false, signal?: AbortSignal) =>
  call<SearchResults>("GET", `/api/search?${new URLSearchParams({ q: query, type, ...(record ? { record: "1" } : {}) })}`, undefined, signal);
export const suggestUsers = () => call<User[]>("GET", "/api/suggestions/users");
export const trendingTags = () => call<{ tag: string; score: number; posts: number }[]>("GET", "/api/trending/tags");
export const recentSearches = () => call<string[]>("GET", "/api/search/recent");
export const clearRecentSearches = () => call<{ ok: true }>("DELETE", "/api/search/recent");

export const setFollow = (id: string, on: boolean) => call<User>(on ? "PUT" : "DELETE", `/api/users/${encodeURIComponent(id)}/follow`);
export const setBlock = (id: string, on: boolean) => call<{ ok: true }>(on ? "PUT" : "DELETE", `/api/users/${encodeURIComponent(id)}/block`);
export const listBlocked = () => call<UserLite[]>("GET", "/api/me/blocks");
export const listCommunities = (options: { category?: string; mine?: boolean } = {}) =>
  call<Page<Community>>("GET", `/api/communities?${new URLSearchParams({ ...(options.category ? { category: options.category } : {}), ...(options.mine ? { mine: "1" } : {}) })}`);
export const createCommunity = (community: { name: string; description: string; visibility: "public" | "private"; rules: string; category?: string }) =>
  call<Community>("POST", "/api/communities", community);
export const getCommunity = (slug: string) => call<Community>("GET", `/api/communities/${encodeURIComponent(slug)}`);
export const listCommunityPosts = (slug: string) => call<Page<Post>>("GET", `/api/communities/${encodeURIComponent(slug)}/posts`);
export const joinCommunity = (slug: string, on: boolean) => call<Community>(on ? "PUT" : "DELETE", `/api/communities/${encodeURIComponent(slug)}/membership`);

export const openConversation = (userId: string) => call<{ id: string }>("POST", "/api/conversations", { userId });
export const createGroup = (title: string, memberIds: string[]) => call<{ id: string }>("POST", "/api/conversations/group", { title, memberIds });
export const listConversations = () => call<Conversation[]>("GET", "/api/conversations");
export const getConversation = (id: string) => call<Conversation>("GET", `/api/conversations/${encodeURIComponent(id)}`);
export const listGroupMembers = (id: string) => call<{ user: UserLite; role: "admin" | "member" }[]>("GET", `/api/conversations/${encodeURIComponent(id)}/members`);
export const addGroupMembers = (id: string, userIds: string[]) => call<{ ok: true }>("POST", `/api/conversations/${encodeURIComponent(id)}/members`, { userIds });
export const removeGroupMember = (id: string, userId: string) => call<{ ok: true }>("DELETE", `/api/conversations/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
export const renameGroup = (id: string, title: string) => call<{ ok: true }>("PATCH", `/api/conversations/${encodeURIComponent(id)}`, { title });
export const listMessages = (id: string, before?: string | null) =>
  call<{ items: ChatMessage[]; next: string | null; readSeqs: number[] }>("GET", `/api/conversations/${encodeURIComponent(id)}/messages?${new URLSearchParams(before ? { before } : {})}`);
export const sendMessage = (id: string, message: { body?: string; replyTo?: string; mediaId?: string }) =>
  call<ChatMessage>("POST", `/api/conversations/${encodeURIComponent(id)}/messages`, message);
export const reactToMessage = (id: string, kind: ReactionKind) =>
  call<{ reactions: ChatMessage["reactions"]; myReaction: ReactionKind | null }>("PUT", `/api/messages/${encodeURIComponent(id)}/reaction`, { kind });
export const markConversationRead = (id: string) => call<{ ok: true }>("POST", `/api/conversations/${encodeURIComponent(id)}/read`);

export const listNotifications = () => call<NotificationItem[]>("GET", "/api/notifications");
export const markNotificationsRead = (ids: string[] | "all") => call<{ unread: number }>("POST", "/api/notifications/read", { ids });
export const getNotificationPrefs = () => call<Record<string, boolean>>("GET", "/api/notifications/prefs");
export const setNotificationPrefs = (prefs: Record<string, boolean>) => call<Record<string, boolean>>("PUT", "/api/notifications/prefs", prefs);
export const myModeration = () => call<{ id: string; action: string; reason: string; at: string; expiresAt: string | null; targetType: string; appeal: string | null }[]>("GET", "/api/me/moderation");
export const fileAppeal = (actionId: string, message: string) => call<{ id: string }>("POST", "/api/appeals", { actionId, message });
export const getPushKey = () => call<{ publicKey: string }>("GET", "/api/push/key");
export const pushSubscribe = (endpoint: string) => call<{ ok: true }>("POST", "/api/push/subscribe", { endpoint });
export const pushUnsubscribe = (endpoint: string) => call<{ ok: true }>("POST", "/api/push/unsubscribe", { endpoint });
export const listSessions = () => call<{ id: string; createdAt: string; lastSeenAt: string; ip: string | null; userAgent: string | null; current: boolean }[]>("GET", "/api/me/sessions");
export const revokeSession = (id: string) => call<{ ok: true }>("DELETE", `/api/me/sessions/${encodeURIComponent(id)}`);
export const revokeOtherSessions = () => call<{ revoked: number }>("POST", "/api/me/sessions/revoke-others");
export const exportMyData = () => call<Record<string, unknown>>("GET", "/api/me/export");
export const requestDeletion = (password: string) => call<{ processAfter: string }>("POST", "/api/me/delete", { password });
export const cancelDeletion = () => call<{ ok: true }>("DELETE", "/api/me/delete");
