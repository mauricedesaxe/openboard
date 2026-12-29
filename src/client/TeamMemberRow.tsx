import type { TeamMember } from "../shared/event-team";

export function TeamMemberRow({
  isRevoking,
  member,
  onRevoke,
}: {
  isRevoking: (roleId: string) => boolean;
  member: TeamMember;
  onRevoke: (roleId: string) => void;
}) {
  const labels = member.grants.map((grant) => grant.role).join(" · ");
  return (
    <div className="team-row">
      <div>
        <strong>{member.email}</strong>
        <span>
          {member.owner && "Event owner"}
          {member.owner && labels && " · "}
          {labels}
        </span>
      </div>
      {!member.owner && (
        <div className="team-row-actions">
          {member.grants.map((grant) => (
            <button
              className="text-button"
              disabled={isRevoking(grant.id)}
              key={grant.id}
              onClick={() => onRevoke(grant.id)}
              type="button"
            >
              {isRevoking(grant.id) ? "Revoking…" : `Revoke ${grant.role}`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
