"use client";
import { useActionState } from "react";
import type { Category } from "@/core/categories";
import { createCategory, saveCategory, type CategoryState } from "./actions";

const start: CategoryState = { round: 0 };

export function CategoryEditor({ businessId, category: c, canEdit }: { businessId: string; category: Category; canEdit: boolean }) {
  const [state, action, pending] = useActionState(saveCategory.bind(null, businessId, c.id), start);
  const tax = [c.taxLineCode, c.taxLineLabel].filter(Boolean).join(" · ") || "No tax line";
  return (
    <details style={{ borderBottom: "1px solid var(--line)", padding: "10px 0" }}>
      <summary>
        <strong>{c.name}</strong>{c.archived && <span className="hint"> (archived)</span>}
        <div className="hint">{tax}{c.taxLineIsPlaceholder && (c.taxLineCode || c.taxLineLabel) ? " · suggested, not confirmed" : ""}</div>
      </summary>
      {canEdit ? (
        <form action={action} key={state.round}>
          <label htmlFor={`name-${c.id}`}>Name</label>
          <input id={`name-${c.id}`} name="name" defaultValue={c.name} required maxLength={80} />
          <label htmlFor={`code-${c.id}`}>Tax line code</label>
          <input id={`code-${c.id}`} name="taxLineCode" defaultValue={c.taxLineCode ?? ""} maxLength={20} />
          <label htmlFor={`label-${c.id}`}>Tax line description</label>
          <input id={`label-${c.id}`} name="taxLineLabel" defaultValue={c.taxLineLabel ?? ""} maxLength={120} />
          {state.error && <p className="error" role="alert">{state.error}</p>}
          {state.message && <p className="hint" role="status">{state.message}</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
            <button className="primary" type="submit" name="intent" value="save" disabled={pending}>Save</button>
            {c.taxLineIsPlaceholder && (c.taxLineCode || c.taxLineLabel) && (
              <button type="submit" name="intent" value="confirm" disabled={pending} formNoValidate>My preparer confirmed this line</button>
            )}
            <button className="link" type="submit" name="intent" value={c.archived ? "restore" : "archive"} disabled={pending} formNoValidate>
              {c.archived ? "Restore" : "Archive"}
            </button>
          </div>
        </form>
      ) : (
        <p className="hint">Only owners and bookkeepers can edit categories.</p>
      )}
    </details>
  );
}

export function AddCategory({ businessId }: { businessId: string }) {
  const [state, action, pending] = useActionState(createCategory.bind(null, businessId), start);
  return (
    <form action={action} key={state.round}>
      <label htmlFor="new-name">Name</label>
      <input id="new-name" name="name" required maxLength={80} placeholder="e.g. Laundry service" />
      <label htmlFor="new-type">Kind</label>
      <select id="new-type" name="type" defaultValue="expense">
        <option value="expense">Expense</option>
        <option value="income">Income</option>
      </select>
      <label htmlFor="new-code">Tax line code (optional)</label>
      <input id="new-code" name="taxLineCode" maxLength={20} />
      <label htmlFor="new-label">Tax line description (optional)</label>
      <input id="new-label" name="taxLineLabel" maxLength={120} />
      <p className="hint">Leave the tax line blank if you aren't sure, and ask your preparer.</p>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      {state.message && <p className="notice" role="status">{state.message}</p>}
      <button className="primary" type="submit" disabled={pending}>{pending ? "Adding…" : "Add category"}</button>
    </form>
  );
}
