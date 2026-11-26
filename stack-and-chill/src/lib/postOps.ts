import type { Post, ReactionKind } from "../data/types";

/** One reaction per user per post; choosing the same kind again removes it. Pure: used by the API and by optimistic UI. */
export function applyReaction(p: Post, kind: ReactionKind): Post {
  const reactions = { ...p.reactions };
  let mine: ReactionKind | null = kind;
  if (p.myReaction === kind) {
    reactions[kind] = Math.max(0, reactions[kind] - 1);
    mine = null;
  } else {
    if (p.myReaction) reactions[p.myReaction] = Math.max(0, reactions[p.myReaction] - 1);
    reactions[kind] += 1;
  }
  return { ...p, reactions, myReaction: mine };
}

export const totalReactions = (p: Post) => p.reactions.like + p.reactions.fire + p.reactions.mind + p.reactions.bug;
