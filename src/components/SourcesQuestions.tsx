"use client";
// "How money comes in" questions, shared by onboarding and the sources settings page.
import { useState } from "react";
import { BANK_FEED_LABELS, BANK_FEED_MODES, CHANNEL_LABELS, NONE, OTHER, PAYMENT_CHANNELS, UNSURE, type HistoryProgramOption, type SourceOption } from "@/core/sources";

export interface SourcesDefaults {
  paymentChannels: string[];
  cardProcessor: string | null;
  bookingPlatform: string | null;
  bookingPlatformName: string | null;
  bankFeedMode: string | null;
  previousSoftware?: string | null;
}

function Pick({ name, legend, help, options, current, otherLabel }: {
  name: string; legend: string; help: string; options: SourceOption[]; current: string | null; otherLabel: string;
}) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      <p className="hint">{help}</p>
      <div className="options">
        {options.map((o) => (
          <label className="choice" key={o.key}>
            <input type="radio" name={name} value={o.key} defaultChecked={current === o.key} />
            <span>{o.label}<span className="hint block">{o.description}{!o.available && " Not switched on for Balance yet; you can still pick it."}</span></span>
          </label>
        ))}
        <label className="choice">
          <input type="radio" name={name} value={OTHER} defaultChecked={current === OTHER} />
          <span>{otherLabel}<span className="hint block">You'll import its export files instead.</span></span>
        </label>
        <label className="choice">
          <input type="radio" name={name} value={UNSURE} defaultChecked={!current} /> Not sure yet
        </label>
      </div>
    </fieldset>
  );
}

export function SourcesQuestions({ choices, defaults, disabled }: {
  choices: { cardProcessors: SourceOption[]; bookingPlatforms: SourceOption[]; bankFeeds: SourceOption[]; historyPrograms?: HistoryProgramOption[] };
  defaults?: SourcesDefaults;
  disabled?: boolean;
}) {
  const [channels, setChannels] = useState<string[]>(defaults?.paymentChannels ?? []);
  const [booking, setBooking] = useState<string | null>(defaults?.bookingPlatform ?? null);
  const toggle = (c: string, on: boolean) => setChannels((cs) => (on ? [...cs, c] : cs.filter((x) => x !== c)));
  return (
    <div onChange={(e) => {
      const t = e.target as HTMLInputElement;
      if (t.name === "sources.bookingPlatform") setBooking(t.value);
    }}>
      <fieldset disabled={disabled}>
        <legend>How do clients pay you?</legend>
        <p className="hint">Pick all that apply. This decides what Balance connects to and which screens you see.</p>
        <div className="options">
          {PAYMENT_CHANNELS.map((c) => (
            <label className="choice" key={c}>
              <input type="checkbox" name="sources.paymentChannels" value={c} checked={channels.includes(c)}
                onChange={(e) => toggle(c, e.target.checked)} /> {CHANNEL_LABELS[c]}
            </label>
          ))}
        </div>
      </fieldset>

      {channels.includes("card_processor") && (
        <Pick name="sources.cardProcessor" legend="Which card processor do you use?" current={defaults?.cardProcessor ?? null}
          help="Balance reads payments, refunds, fees and deposits from it. It never sees card numbers."
          options={choices.cardProcessors} otherLabel="Another one" />
      )}

      {channels.includes("booking_platform") && (
        <>
          <Pick name="sources.bookingPlatform" legend="Which booking software takes your payments?" current={booking}
            help="Balance reads payments and deposits from it, not appointments or client notes."
            options={choices.bookingPlatforms} otherLabel="It's not listed" />
          {booking === OTHER && (
            <>
              <label htmlFor="bookingName">What is it called?</label>
              <input id="bookingName" name="sources.bookingPlatformName" maxLength={60} defaultValue={defaults?.bookingPlatformName ?? ""} />
              <p className="hint">Just the product name, so imports are labelled. No account details.</p>
            </>
          )}
        </>
      )}

      <fieldset disabled={disabled}>
        <legend>How should bank and card statements come in?</legend>
        <p className="hint">Bank lines are how Balance checks that deposits arrived and finds spending you haven't recorded.</p>
        <div className="options">
          {BANK_FEED_MODES.map((m) => (
            <label className="choice" key={m}>
              <input type="radio" name="sources.bankFeedMode" value={m} defaultChecked={defaults?.bankFeedMode === m}
                disabled={m === "automatic" && choices.bankFeeds.length === 0} /> {BANK_FEED_LABELS[m]}
            </label>
          ))}
          <label className="choice">
            <input type="radio" name="sources.bankFeedMode" value={UNSURE} defaultChecked={!defaults?.bankFeedMode} /> Not sure yet
          </label>
        </div>
      </fieldset>

      <fieldset disabled={disabled}>
        <legend>Are you bringing records over from another program?</legend>
        <p className="hint">Balance can bring in past years from personal finance and bookkeeping programs, with the categories you already gave them.</p>
        <div className="options">
          {(choices.historyPrograms ?? []).map((p) => (
            <label className="choice" key={p.key}>
              <input type="radio" name="sources.previousSoftware" value={p.key} defaultChecked={defaults?.previousSoftware === p.key} /> Yes, from {p.label}
            </label>
          ))}
          <label className="choice">
            <input type="radio" name="sources.previousSoftware" value={OTHER} defaultChecked={defaults?.previousSoftware === OTHER} /> Yes, from another program or a spreadsheet
          </label>
          <label className="choice">
            <input type="radio" name="sources.previousSoftware" value={NONE} defaultChecked={defaults?.previousSoftware === NONE} /> No, I'm starting fresh
          </label>
          <label className="choice">
            <input type="radio" name="sources.previousSoftware" value={UNSURE} defaultChecked={!defaults?.previousSoftware} /> Not sure yet
          </label>
        </div>
      </fieldset>
    </div>
  );
}
