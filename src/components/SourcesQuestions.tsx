"use client";
// "How money comes in" questions, shared by onboarding and the sources settings page.
import { useState } from "react";
import {
  BANK_FEED_LABELS, BANK_FEED_MODES, channelLabel, channelsFor, NONE, OTHER, STORE_COMMISSION_CHOICES, UNSURE, type HistoryProgramOption, type SourceOption,
} from "@/core/sources";

export interface SourcesDefaults {
  paymentChannels: string[];
  cardProcessor: string | null;
  bookingPlatform: string | null;
  bookingPlatformName: string | null;
  bankFeedMode: string | null;
  previousSoftware?: string | null;
  appStores?: string[];
  reseller?: string | null;
  resellerName?: string | null;
  storeCommissionBps?: number | null;
  marketplaces?: string[];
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
            <span>{o.label}<span className="hint block">{o.description}{!o.available && " Not switched on for two pans yet; you can still pick it."}</span></span>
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

export function SourcesQuestions({ choices, defaults, disabled, businessType = null, alsoDoes = [], storeConnected = false }: {
  choices: {
    cardProcessors: SourceOption[]; bookingPlatforms: SourceOption[]; bankFeeds: SourceOption[];
    appStores?: SourceOption[]; resellers?: SourceOption[]; marketplaces?: SourceOption[]; historyPrograms?: HistoryProgramOption[];
  };
  defaults?: SourcesDefaults;
  disabled?: boolean;
  businessType?: string | null;
  /** Other kinds of work the business also does; their ways to get paid are listed too. */
  alsoDoes?: string[];
  /** A connected store keeps its own commission rate, so the question says where that one is. */
  storeConnected?: boolean;
}) {
  const apps = businessType === "software";
  const selling = apps || businessType === "marketplace";
  const ways = channelsFor(businessType, alsoDoes);
  // A channel saved earlier stays listed, so changing type never hides an answer.
  const offered = [...ways, ...(defaults?.paymentChannels ?? []).filter((c) => !ways.includes(c as never))] as ReturnType<typeof channelsFor>;
  const [channels, setChannels] = useState<string[]>(defaults?.paymentChannels ?? []);
  const [booking, setBooking] = useState<string | null>(defaults?.bookingPlatform ?? null);
  const [reseller, setReseller] = useState<string | null>(defaults?.reseller ?? null);
  const toggle = (c: string, on: boolean) => setChannels((cs) => (on ? [...cs, c] : cs.filter((x) => x !== c)));
  return (
    <div onChange={(e) => {
      const t = e.target as HTMLInputElement;
      if (t.name === "sources.bookingPlatform") setBooking(t.value);
      if (t.name === "sources.reseller") setReseller(t.value);
    }}>
      <fieldset disabled={disabled}>
        <legend>{selling ? "Where do customers buy?" : "How do clients pay you?"}</legend>
        <p className="hint">Pick all that apply. This decides what two pans connects to and which screens you see.</p>
        <div className="options">
          {offered.map((c) => (
            <label className="choice" key={c}>
              <input type="checkbox" name="sources.paymentChannels" value={c} checked={channels.includes(c)}
                onChange={(e) => toggle(c, e.target.checked)} /> {channelLabel(c, businessType)}
            </label>
          ))}
        </div>
      </fieldset>

      {channels.includes("app_store") && (
        <>
          <fieldset disabled={disabled}>
            <legend>Which app stores do you sell in?</legend>
            <p className="hint">two pans reads each month's sales, the store's commission and its deposit.</p>
            <div className="options">
              {(choices.appStores ?? []).map((o) => (
                <label className="choice" key={o.key}>
                  <input type="checkbox" name="sources.appStores" value={o.key} defaultChecked={defaults?.appStores?.includes(o.key)} />
                  <span>{o.label}<span className="hint block">{o.description}</span></span>
                </label>
              ))}
              <label className="choice">
                <input type="checkbox" name="sources.appStores" value={OTHER} defaultChecked={defaults?.appStores?.includes(OTHER)} />
                <span>{choices.appStores?.length ? "Another store" : "A store"}<span className="hint block">You'll import its monthly financial reports.</span></span>
              </label>
            </div>
          </fieldset>
          <fieldset disabled={disabled}>
            <legend>What commission do the stores take?</legend>
            <p className="hint">The rate splits what customers paid, less what you earned, into commission and the tax the store kept.</p>
            {storeConnected && (
              <p className="hint">This is only the starting rate for a store you haven't set up yet. A connected store uses the rate shown under Your sources, and changing this answer doesn't change it.</p>
            )}
            <div className="options">
              {STORE_COMMISSION_CHOICES.map((c) => (
                <label className="choice" key={c.value}>
                  <input type="radio" name="sources.storeCommission" value={c.value} defaultChecked={String(defaults?.storeCommissionBps ?? "") === c.value} /> {c.label}
                </label>
              ))}
              <label className="choice">
                <input type="radio" name="sources.storeCommission" value={UNSURE} defaultChecked={defaults?.storeCommissionBps == null} /> Not sure yet
              </label>
            </div>
          </fieldset>
        </>
      )}

      {channels.includes("marketplace") && (
        <fieldset disabled={disabled}>
          <legend>Which marketplaces do you sell on?</legend>
          <p className="hint">two pans reads each one's sales, fees, shipping labels and payouts. The sales tax it collected stays off your profit.</p>
          <div className="options">
            {(choices.marketplaces ?? []).map((o) => (
              <label className="choice" key={o.key}>
                <input type="checkbox" name="sources.marketplaces" value={o.key} defaultChecked={defaults?.marketplaces?.includes(o.key)} />
                <span>{o.label}<span className="hint block">{o.description}</span></span>
              </label>
            ))}
            <label className="choice">
              <input type="checkbox" name="sources.marketplaces" value={OTHER} defaultChecked={defaults?.marketplaces?.includes(OTHER)} />
              <span>{choices.marketplaces?.length ? "Another marketplace" : "A marketplace"}<span className="hint block">You'll import its sales reports as CSV files.</span></span>
            </label>
          </div>
        </fieldset>
      )}

      {channels.includes("reseller") && (
        <>
          <Pick name="sources.reseller" legend="Which reseller sells for you?" current={reseller}
            help="A reseller is the seller of record: it collects the sales tax, takes a fee and pays you the rest."
            options={choices.resellers ?? []} otherLabel="It's not listed" />
          {reseller === OTHER && (
            <>
              <label htmlFor="resellerName">What is it called?</label>
              <input id="resellerName" name="sources.resellerName" maxLength={60} defaultValue={defaults?.resellerName ?? ""} />
            </>
          )}
        </>
      )}

      {channels.includes("card_processor") && (
        <Pick name="sources.cardProcessor" legend={apps ? "Which payment processor does your site use?" : "Which card processor do you use?"} current={defaults?.cardProcessor ?? null}
          help="two pans reads payments, refunds, fees and deposits from it. It never sees card numbers."
          options={choices.cardProcessors} otherLabel="Another one" />
      )}

      {channels.includes("booking_platform") && (
        <>
          <Pick name="sources.bookingPlatform" legend="Which booking software takes your payments?" current={booking}
            help="two pans reads payments and deposits from it, not appointments or client notes."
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
        <p className="hint">Bank lines are how balance checks that deposits arrived and finds spending you haven't recorded.</p>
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
        <p className="hint">two pans can bring in past years from personal finance and bookkeeping programs, with the categories you already gave them.</p>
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
