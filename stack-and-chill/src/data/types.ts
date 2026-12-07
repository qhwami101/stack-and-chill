export type Presentation = "masculine" | "feminine" | "neutral";

export interface AvatarConfig {
  presentation: Presentation;
  skin: number;
  face: number;
  eyes: number;
  brows: number;
  nose: number;
  mouth: number;
  hair: number;
  hairColor: number;
  facial: number;
  top: number;
  accessory: number;
  glasses: number;
  headwear: number;
  bg: number;
  effect: number;
  photo?: string;
}

export interface Achievement { key: string; label: string }

export interface UserLite {
  id: string;
  techName: string;
  displayName: string;
  avatar: AvatarConfig;
  verified: boolean;
  virtual?: boolean;
  bot?: boolean;
}

export interface User extends UserLite {
  bio: string;
  location: string;
  experience: string;
  skills: string[];
  languages: string[];
  technologies: string[];
  interests: string[];
  learning: string[];
  career: string[];
  links: { label: string; url: string }[];
  followers: number;
  following: number;
  posts: number;
  joined: string;
  followedByMe: boolean;
  blockedByMe: boolean;
  isMe: boolean;
  achievements: Achievement[];
}

export interface Me {
  id: string;
  email: string | null;
  emailVerified: boolean;
  techName: string | null;
  status: string;
  restrictedUntil: string | null;
  verified: boolean;
  onboardingStep: number;
  onboardingDone: boolean;
  isAdmin: boolean;
  csrf: string;
  unread: { notifications: number; messages: number };
  deletionPending: string | null;
}

export type PostKind = "text" | "code" | "meme" | "project" | "question" | "link";
export type FeedFilter = "for-you" | "following" | "latest" | "code" | "memes" | "projects" | "questions" | "tutorials";
export type ReactionKind = "like" | "fire" | "mind" | "bug";

export interface CodePayload {
  title: string;
  language: string;
  source: string;
  description?: string;
  revision: number;
}

export interface MemePanel {
  caption: string;
  mood: "calm" | "panic" | "smug" | "tired";
}

export interface MemePayload {
  alt: string;
  panels: MemePanel[];
}

export interface ProjectPayload {
  name: string;
  summary: string;
  stack: string[];
  repo?: string;
}

export interface MediaItem {
  id: string;
  url: string;
  width: number;
  height: number;
  alt: string;
}

export interface Post {
  id: string;
  author: UserLite;
  kind: PostKind;
  createdAt: string;
  editedAt?: string;
  body: string;
  tags: string[];
  visibility: "public" | "followers";
  reactions: Record<ReactionKind, number>;
  myReaction: ReactionKind | null;
  comments: number;
  reposts: number;
  bookmarked: boolean;
  reposted: boolean;
  mine: boolean;
  media: MediaItem[];
  community?: { slug: string; name: string };
  code?: CodePayload;
  meme?: MemePayload;
  project?: ProjectPayload;
  link?: { url: string; title: string };
}

export interface Comment {
  id: string;
  postId: string;
  author: UserLite;
  parentId: string | null;
  body: string;
  createdAt: string;
  editedAt?: string;
  mine: boolean;
}

export interface Page<T> { items: T[]; next: string | null }

export interface CommunityLite {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string | null;
  visibility: "public" | "private";
  members: number;
  joined: boolean;
  role: "member" | "moderator" | "owner" | null;
  rules: string;
  createdAt: string;
}

export type Community = CommunityLite;

export interface ChatReactions extends Record<ReactionKind, number> {}

export interface Conversation {
  id: string;
  kind: "direct" | "group";
  title: string | null;
  with: UserLite | null;
  members: UserLite[];
  memberCount: number;
  myRole: "admin" | "member";
  unread: number;
  last: { body: string; at: string; fromMe: boolean } | null;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  seq: number;
  fromMe: boolean;
  body: string;
  at: string;
  sender: UserLite | null;
  replyTo: { id: string; body: string; senderName: string; hasImage: boolean } | null;
  media: { id: string; url: string; width: number; height: number } | null;
  reactions: ChatReactions;
  myReaction: ReactionKind | null;
}

export interface NotificationItem {
  id: string;
  kind: "follow" | "reaction" | "comment" | "mention" | "message" | "community" | "moderation" | "announcement";
  actor?: UserLite;
  postId?: string;
  text: string;
  at: string;
  read: boolean;
}
