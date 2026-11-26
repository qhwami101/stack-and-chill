import type { Param } from "../db";

/**
 * SQL predicate: may viewer `v` (user id, or "" for anonymous) see post alias `p`?
 * Requires `users u` joined on p.author_id. Encodes, in ONE place, every visibility rule:
 * not removed, author active, followers-only, private communities, and blocks in either direction.
 * Returns the SQL plus the positional params (in order) so callers can't forget to bind them.
 */
export function postVisible(viewerId: string | null, p = "p", u = "u"): { sql: string; params: Param[] } {
  const v = viewerId ?? "";
  return {
    sql: `(${p}.removed_at IS NULL AND ${u}.status IN ('active','restricted') AND ${u}.tech_name IS NOT NULL
      AND (${p}.visibility = 'public' OR ${p}.author_id = ? OR EXISTS (SELECT 1 FROM follows vf WHERE vf.follower_id = ? AND vf.followee_id = ${p}.author_id))
      AND (${p}.community_id IS NULL OR EXISTS (SELECT 1 FROM communities vc WHERE vc.id = ${p}.community_id AND vc.status = 'active'
            AND (vc.visibility = 'public' OR EXISTS (SELECT 1 FROM community_members vm WHERE vm.community_id = vc.id AND vm.user_id = ?))))
      AND NOT EXISTS (SELECT 1 FROM user_blocks vb WHERE (vb.blocker_id = ? AND vb.blocked_id = ${p}.author_id) OR (vb.blocker_id = ${p}.author_id AND vb.blocked_id = ?)))`,
    params: [v, v, v, v, v],
  };
}
