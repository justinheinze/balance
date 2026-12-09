"use client";
import { rememberScroll, useKeepScroll } from "./SettingSheet";

/**
 * An on/off setting as one row: its name and a line on what it does, and a switch.
 * On phones, flipping it saves right away (the whole form is sent, so the other
 * settings in it go unchanged); on a computer the form's Save button saves, as before.
 */
export function SettingToggle({ name, label, hint, defaultChecked, disabled }: {
  name: string; label: string; hint?: React.ReactNode; defaultChecked: boolean; disabled?: boolean;
}) {
  useKeepScroll();
  const onChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const form = e.currentTarget.form;
    if (!form || !window.matchMedia("(max-width: 959px)").matches) return;
    rememberScroll();
    form.requestSubmit();
  };
  return (
    <label className="setting-toggle">
      <span className="setting-text">
        <span className="title">{label}</span>
        {hint && <span className="hint">{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" name={name} defaultChecked={defaultChecked} disabled={disabled} onChange={onChange} />
    </label>
  );
}
