function callMembersOf(meeting: string): string {
  return `(SELECT call.id FROM meetings call WHERE call.id = ${meeting}.id OR (call.capture_of = ${meeting}.id AND (call.merged_into IS NULL OR call.merged_into = ${meeting}.id)))`;
}

export function recordedCallSql(meeting: string, userId: string): string {
  return `EXISTS (SELECT 1 FROM meetings recorded WHERE recorded.merged_into = ${meeting}.id AND recorded.owner_id = ${userId} AND recorded.owner_id <> ${meeting}.owner_id)`;
}

export function inCallSql(meeting: string, userId: string): string {
  const members = callMembersOf(meeting);
  return `(
    EXISTS (SELECT 1 FROM meetings joined WHERE joined.merged_into = ${meeting}.id)
    AND EXISTS (
      SELECT 1 FROM users member JOIN users call_owner ON call_owner.id = ${meeting}.owner_id
       WHERE member.id = ${userId} AND member.id <> call_owner.id
         AND (
           EXISTS (SELECT 1 FROM meetings copy WHERE copy.id IN ${members} AND copy.owner_id = member.id)
           OR (
             split_part(lower(member.email), '@', 2) = split_part(lower(call_owner.email), '@', 2)
             AND (
               EXISTS (SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id IN ${members} AND lower(trim(mp.email)) = lower(member.email))
               OR EXISTS (
                 SELECT 1 FROM meeting_speakers ms LEFT JOIN users spoken ON spoken.id = ms.user_id
                  WHERE ms.meeting_id IN ${members} AND lower(trim(COALESCE(spoken.email, ms.email))) = lower(member.email)
               )
             )
           )
         )
    )
  )`;
}
