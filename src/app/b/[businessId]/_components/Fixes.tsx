"use client";
import { useActionState } from "react";
import type { LineTable } from "@/core/corrections";
import { setCategoryAction, voidAction, type FixState } from "./actions";

const none: FixState = {};

/** A category dropdown with its own Save, for one line of a saved entry. */
export function CategoryPicker({ businessId, table, recordId, current, categories, label }: {
  businessId: string; table: LineTable; recordId: string; current: string | null; label: string;
  categories: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState(setCategoryAction.bind(null, businessId, table, recordId), none);
  return (
    <form action={action}>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <select name="categoryId" defaultValue={current ?? ""} aria-label={label} style={{ flex: 1, margin: 0, minWidth: 0 }} required>
          {!current && <option value="" disabled>Choose a category</option>}
          {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button type="submit" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
      </div>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.message && <p className="hint" role="status">{state.message}</p>}
    </form>
  );
}

/** "Entered by mistake?" with a required reason. Voids; never deletes. */
export function VoidForm({ businessId, table, id, what }: { businessId: string; table: "payments" | "expenses"; id: string; what: string }) {
  const [state, action, pending] = useActionState(voidAction.bind(null, businessId, table, id), none);
  return (
    <details>
      <summary>Entered by mistake?</summary>
      <form action={action}>
        <p className="hint">Voiding takes this {what} out of every report. It stays on record with your reason, and nothing is deleted.</p>
        <label htmlFor="void-reason">Reason</label>
        <input id="void-reason" name="reason" required minLength={3} maxLength={200} placeholder="e.g. Entered twice" />
        {state.error && <p className="error" role="alert">{state.error}</p>}
        <button type="submit" disabled={pending}>{pending ? "Voiding…" : `Void this ${what}`}</button>
      </form>
    </details>
  );
}
