import { adjust } from "./actions";

/** Expire or correct a gift card or package balance. Shared with the gift cards page. */
export function AdjustForm({ businessId, kind, targetId, cards, currency, today, balance }: {
  businessId: string; kind: "gift_card" | "package"; targetId?: string | null;
  /** Gift cards to choose from, when balances are kept per card. */
  cards?: { id: string; label: string }[];
  currency: string; today: string; balance: string;
}) {
  return (
    <details>
      <summary>Expire or correct the balance</summary>
      <form action={adjust.bind(null, businessId)}>
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="currency" value={currency} />
        {targetId && <input type="hidden" name="targetId" value={targetId} />}
        {!targetId && cards && cards.length > 0 && (
          <>
            <label htmlFor="adj-card">Card</label>
            <select id="adj-card" name="targetId" defaultValue="">
              <option value="">Not linked to a card</option>
              {cards.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          </>
        )}
        <fieldset>
          <legend>What happened?</legend>
          <div className="options">
            <label className="choice"><input type="radio" name="reason" value="expired" defaultChecked /> Expired: no longer owed <span className="hint block">Counts as income on accrual books.</span></label>
            <label className="choice"><input type="radio" name="reason" value="correction" /> A correction</label>
          </div>
        </fieldset>
        <div className="field-row">
          <div>
            <label htmlFor={`adj-amt-${targetId ?? kind}`}>Amount</label>
            <input id={`adj-amt-${targetId ?? kind}`} name="amount" className="num" inputMode="decimal" placeholder="0.00" required />
            <span className="hint block">Now owed: {balance}</span>
          </div>
          <div>
            <label htmlFor={`adj-dir-${targetId ?? kind}`}>For a correction</label>
            <select id={`adj-dir-${targetId ?? kind}`} name="direction" defaultValue="down">
              <option value="down">Lower the balance</option>
              <option value="up">Raise the balance</option>
            </select>
          </div>
          <div>
            <label htmlFor={`adj-date-${targetId ?? kind}`}>Date</label>
            <input id={`adj-date-${targetId ?? kind}`} name="date" type="date" defaultValue={today} max={today} required />
          </div>
        </div>
        <label htmlFor={`adj-note-${targetId ?? kind}`}>Note (optional)</label>
        <input id={`adj-note-${targetId ?? kind}`} name="note" maxLength={140} autoComplete="off" />
        <div className="submit-bar"><button className="primary" type="submit">Save</button></div>
      </form>
    </details>
  );
}
