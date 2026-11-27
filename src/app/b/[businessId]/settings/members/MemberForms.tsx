"use client";
import { useActionState } from "react";
import type { Member } from "@/core/members";
import { addMemberAction, changeRoleAction, removeMemberAction, type MemberState } from "./actions";

type Roles = [string, string][];
const start: MemberState = { round: 0 };

export function AddMember({ businessId, roles }: { businessId: string; roles: Roles }) {
  const [state, action, pending] = useActionState(addMemberAction.bind(null, businessId), start);
  return (
    <form action={action} key={state.round}>
      <label htmlFor="email">Email address</label>
      <input id="email" name="email" type="email" autoComplete="off" required maxLength={254} placeholder="name@example.com" />
      <label htmlFor="new-role">Role</label>
      <select id="new-role" name="role" defaultValue="bookkeeper">
        {roles.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <p className="hint">No invitation is emailed yet. Tell them to sign in at this site with this address; the sign-in link goes to their inbox.</p>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.message && <p className="notice" role="status">{state.message}</p>}
      <button className="primary" type="submit" disabled={pending}>{pending ? "Adding…" : "Add member"}</button>
    </form>
  );
}

export function MemberRow({ businessId, member, roles, isYou }: { businessId: string; member: Member; roles: Roles; isYou: boolean }) {
  const [changed, change, changing] = useActionState(changeRoleAction.bind(null, businessId, member.userId), start);
  const [removed, remove, removing] = useActionState(removeMemberAction.bind(null, businessId, member.userId), start);
  const error = changed.error ?? removed.error;
  return (
    <div style={{ padding: "12px 0", borderBottom: "1px solid var(--line)" }}>
      <strong style={{ overflowWrap: "anywhere" }}>{member.email}</strong>{isYou && <span className="hint"> (you)</span>}
      <div className="hint">{member.hasSignedIn ? "Has signed in" : "Hasn't signed in yet"}</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
        <form action={change} key={`${member.role}-${changed.round}`} style={{ display: "flex", gap: 8, flex: "1 1 220px" }}>
          <select name="role" defaultValue={member.role} aria-label={`Role for ${member.email}`} style={{ flex: 1, margin: 0 }}>
            {roles.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button type="submit" disabled={changing}>{changing ? "Saving…" : "Save"}</button>
        </form>
        <form action={remove}>
          <button className="link" type="submit" disabled={removing}>{removing ? "Removing…" : "Remove access"}</button>
        </form>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
