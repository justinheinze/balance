import { STATUS_LABELS, type InvoiceStatus } from "@/core/invoices";

export function StatusBadge({ status, daysLate }: { status: InvoiceStatus; daysLate?: number }) {
  const tone = status === "paid" ? "ok" : status === "late" ? "warn" : "";
  return <span className={`badge ${tone}`}>{status === "late" && daysLate ? `${daysLate} ${daysLate === 1 ? "day" : "days"} late` : STATUS_LABELS[status]}</span>;
}
