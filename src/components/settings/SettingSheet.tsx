"use client";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronRight } from "lucide-react";

const SCROLL_KEY = "balance.settings-scroll";

const UNSURE = /^(not sure( yet)?|ask my preparer)$/i;

/** Saving reloads the page with a "Saved" note; this puts the page back where it was. */
export function useKeepScroll() {
  const params = useSearchParams();
  useEffect(() => {
    const y = Number(sessionStorage.getItem(SCROLL_KEY));
    if (!y) return;
    sessionStorage.removeItem(SCROLL_KEY);
    requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, y)));
  }, [params]);
}

/** Remembers where the page is before a save sends the form. */
export function rememberScroll() { sessionStorage.setItem(SCROLL_KEY, String(Math.round(window.scrollY))); }

/** The answer a sheet holds, read from its ticked options, as a short line for the row. */
function readValue(box: HTMLElement | null, empty: string): { text: string; unsure: boolean } {
  if (!box) return { text: empty, unsure: false };
  const ticked = Array.from(box.querySelectorAll<HTMLInputElement>("input[type=radio]:checked, input[type=checkbox]:checked"))
    .filter((i) => !i.dataset.notAnswer);
  const names = ticked.map((i) => {
    const label = i.closest("label");
    if (!label) return "";
    // The option's own words, without its description line.
    const copy = label.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".hint, input").forEach((n) => n.remove());
    return copy.textContent?.trim() ?? "";
  }).filter(Boolean);
  const typed = Array.from(box.querySelectorAll<HTMLInputElement>("input[data-show]")).map((i) => i.value.trim() && `${i.value.trim()}${i.dataset.show}`).filter(Boolean);
  const all = [...names, ...typed];
  if (all.length === 0) return { text: empty, unsure: false };
  return { text: all.join(", "), unsure: all.length === 1 && UNSURE.test(all[0]!) };
}

/**
 * One setting as a row on phones: the question and its current answer, and a tap
 * opens a sheet with the choices. Picking a single answer saves right away (the
 * whole form is sent, so the other answers are sent unchanged); a sheet with
 * several ticks or a typed value saves with its Done button. On a computer the
 * choices sit inline as before and the page's Save button saves them.
 *
 * Put it inside the page's <form>: the choices stay in that form wherever the sheet is.
 */
export function SettingSheet({ label, hint, empty = "Not set", multi = false, children }: {
  label: string;
  hint?: React.ReactNode;
  empty?: string;
  /** Several ticks or typed values: the sheet waits for Done instead of saving on the first pick. */
  multi?: boolean;
  children: React.ReactNode;
}) {
  const sheet = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [value, setValue] = useState<{ text: string; unsure: boolean }>({ text: "", unsure: false });
  const dirty = useRef(false);
  const params = useSearchParams();
  useEffect(() => { setValue(readValue(body.current, empty)); }, [empty, params]);
  useKeepScroll();

  const save = () => {
    const form = sheet.current?.closest("form");
    if (form && dirty.current) { dirty.current = false; rememberScroll(); form.requestSubmit(); }
  };
  const close = () => { sheet.current?.close(); };
  const onChange = (e: React.FormEvent) => {
    setValue(readValue(body.current, empty));
    if (!sheet.current?.open) return; // inline on a computer: the page's Save button saves
    dirty.current = true;
    const t = e.target as HTMLInputElement;
    if (!multi && t.type === "radio") { close(); }
  };

  // Swipe down to close, as the Go to sheet does. A drag starts only at the top of the list.
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const onTouchStart = (e: React.TouchEvent) => {
    const y = e.touches[0]?.clientY;
    drag.current = y !== undefined && (body.current?.scrollTop ?? 0) <= 0 ? { y, dy: 0 } : null;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const d = drag.current, el = sheet.current, y = e.touches[0]?.clientY;
    if (!d || !el || y === undefined) return;
    d.dy = Math.max(0, y - d.y);
    el.style.transition = "none";
    el.style.transform = d.dy ? `translateY(${d.dy}px)` : "";
  };
  const onTouchEnd = () => {
    const d = drag.current, el = sheet.current;
    drag.current = null;
    if (!d || !el) return;
    el.style.transition = "";
    el.style.transform = "";
    if (d.dy > Math.min(80, el.offsetHeight / 3)) close();
  };

  return (
    <div className="setting">
      <button type="button" className={label.length > 32 ? "setting-row stacked" : "setting-row"} aria-haspopup="dialog" onClick={() => { sheet.current?.showModal(); body.current?.focus(); }}>
        <span className="setting-label">{label}</span>
        <span className={value.unsure ? "setting-value unsure" : "setting-value"}>{value.text}</span>
        <ChevronRight size={18} aria-hidden className="chev" />
      </button>
      <dialog ref={sheet} className="go-sheet setting-sheet" aria-label={label}
        onClick={(e) => { if (e.target === e.currentTarget) close(); }} onClose={save}
        onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd}>
        <div className="go-sheet-body" ref={body} tabIndex={-1} onChange={onChange}>
          <button type="button" className="go-grab" onClick={close} aria-label="Close" />
          <p className="setting-sheet-title" aria-hidden>{label}</p>
          {hint && <p className="hint setting-sheet-hint">{hint}</p>}
          {children}
          <div className="setting-done"><button type="button" className="primary" onClick={close}>Done</button></div>
        </div>
      </dialog>
    </div>
  );
}

/** A short group heading over a run of setting rows, like "What you sell". */
export function SettingGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="setting-group">
      <h2>{title}</h2>
      <div className="setting-group-body">{children}</div>
    </section>
  );
}
