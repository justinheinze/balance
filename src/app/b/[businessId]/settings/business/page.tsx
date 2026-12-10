import { notFound } from "next/navigation";
import { BUSINESS_TYPE_INFO, businessTypeInfo, MARKETPLACE_SELLS, OFFERED_BUSINESS_TYPES } from "@/core/business-types";
import { APP_WORK_LOCATIONS, MARKETPLACE_WORK_LOCATIONS, WORK_LOCATION_LABELS, WORK_LOCATIONS } from "@/core/home-mileage";
import { businessShape, MENU_PROFILE_COLUMNS } from "@/core/menu";
import { teamChoices } from "@/core/onboarding-steps";
import { can } from "@/core/roles";
import { ledger } from "@/lib/db";
import { requireMembership, keptRead } from "@/lib/session";
import { PageHeader } from "@/components/ui";
import { SettingGroup, SettingSheet } from "@/components/settings/SettingSheet";
import { saveAboutBusiness } from "./actions";

const asChoice = (v: boolean | null | undefined) => (v === true ? "yes" : v === false ? "no" : "unsure");
const YES_NO = [["yes", "Yes"], ["no", "No"], ["unsure", "Not sure yet"]] as const;

// What the business does, as answered in onboarding. The menu, the Reports
// list and the wording follow these answers, so changing them here changes
// what the app offers.
export default async function AboutBusiness({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { businessId } = await params;
  const q = await searchParams;
  const m = await requireMembership(businessId);
  if (!can(m.role, "viewReports")) notFound();
  const owner = can(m.role, "editTaxSettings");
  const p = await keptRead(m, "/settings/business#1", [await params, await searchParams], async (db) =>
    (await db.query(`SELECT ${MENU_PROFILE_COLUMNS}, sells_retail, sends_invoices, sells_personal_items FROM business_profiles WHERE business_id = $1`, [businessId])).rows[0],
  );
  const shape = businessShape(p);
  const terms = businessTypeInfo(shape.type).terms;
  const team = p?.practitioner_arrangement ?? "unsure";
  const locations: string[] = p?.work_locations ?? [];
  // No appointment work: apps and marketplace selling only.
  const noFrontDesk = !shape.services;
  const appsOnly = noFrontDesk && !shape.marketplace;
  const locationChoices = appsOnly ? APP_WORK_LOCATIONS : noFrontDesk ? MARKETPLACE_WORK_LOCATIONS
    : WORK_LOCATIONS.map((w) => ({ value: w, label: WORK_LOCATION_LABELS[w].label }));
  const sells: string[] = p?.marketplace_sells ?? [];

  const yesNo = (name: string, label: string, hint: string, current: boolean | null | undefined) => (
    <SettingSheet label={label} hint={hint}>
      <fieldset disabled={!owner}>
        <legend className="visually-hidden">{label}</legend>
        <div className="options">
          {YES_NO.map(([v, text]) => (
            <label className="choice" key={v}><input type="radio" name={name} value={v} defaultChecked={asChoice(current) === v} /> {text}</label>
          ))}
        </div>
      </fieldset>
    </SettingSheet>
  );

  return (
    <>
      {q.saved && <p className="notice ok" role="status">Saved. The menu now follows your answers.</p>}
      {q.error && <p className="error" role="alert">{q.error}</p>}
      <PageHeader title="About the business" description="What the business does and who does the work. The menu, reports and wording follow these answers." />
      <form action={saveAboutBusiness.bind(null, businessId)} className={owner ? "setting-autosave" : undefined}>
        <SettingGroup title="What you do">
          <SettingSheet label="Kind of business" hint="Changing it adds the new type's starting categories and changes the wording. Categories you already have stay.">
            <fieldset disabled={!owner}>
              <legend className="visually-hidden">What kind of business is this?</legend>
              <div className="options">
                {OFFERED_BUSINESS_TYPES.map((t) => (
                  <label className="choice" key={t}>
                    <input type="radio" name="businessType" value={t} defaultChecked={shape.type === t} required />
                    <span>{BUSINESS_TYPE_INFO[t].label}<span className="hint block">{BUSINESS_TYPE_INFO[t].hint}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
          </SettingSheet>
          <SettingSheet label="Other kinds of work" multi empty="None"
            hint="Like selling apps alongside photography. Each one adds its categories and pages. A separate company is better as its own business, with its own books.">
            <fieldset disabled={!owner}>
              <legend className="visually-hidden">Does this business do any other kind of work?</legend>
              <div className="options">
                {OFFERED_BUSINESS_TYPES.map((t) => (
                  <label className="choice" key={t}>
                    <input type="checkbox" name="alsoDoes" value={t} defaultChecked={t !== shape.type && shape.kinds.includes(t)} /> {BUSINESS_TYPE_INFO[t].label}
                  </label>
                ))}
              </div>
            </fieldset>
          </SettingSheet>
          <SettingSheet label={terms.teamQuestion} hint={<>&quot;Just me&quot; takes the {terms.people} page and tips off the menu.</>}>
            <fieldset disabled={!owner}>
              <legend className="visually-hidden">{terms.teamQuestion}</legend>
              <div className="options">
                {teamChoices(terms, appsOnly, noFrontDesk).map(([v, label]) => (
                  <label className="choice" key={v}><input type="radio" name="team" value={v} defaultChecked={team === v} /> {label}</label>
                ))}
              </div>
            </fieldset>
          </SettingSheet>
        </SettingGroup>
        <SettingGroup title="What you sell">
          {yesNo("sellsPackages", "Packages or memberships", "Prepaid bundles of sessions or monthly memberships. Adds Packages to the menu.", p?.sells_packages)}
          {yesNo("sellsGiftCards", "Gift cards", "Do you sell gift cards? Adds Gift cards to the menu.", p?.sells_gift_cards)}
          {yesNo("sendsInvoices", "Invoices to clients", "Bills paid later, like a deposit and balance for a shoot or a project. Adds Invoices to the menu.", p?.sends_invoices)}
          {shape.type !== "marketplace" && yesNo("sellsRetail", "Products too", `Do you sell products, like ${terms.retailExamples}?`, p?.sells_retail)}
        </SettingGroup>
        {shape.marketplace && (
          <SettingGroup title="Selling on marketplaces">
            <SettingSheet label="What you sell there" multi empty="Not sure yet"
              hint="Things you buy or make have their costs kept, so the cost comes off when each one sells. Leave all unticked if you're not sure yet.">
              <fieldset disabled={!owner}>
                <legend className="visually-hidden">What do you sell on marketplaces?</legend>
                <div className="options">
                  {MARKETPLACE_SELLS.map((c) => (
                    <label className="choice" key={c.value}>
                      <input type="checkbox" name="marketplaceSells" value={c.value} defaultChecked={sells.includes(c.value)} />
                      <span>{c.label}<span className="hint block">{c.hint}</span></span>
                    </label>
                  ))}
                </div>
              </fieldset>
            </SettingSheet>
            {yesNo("sellsPersonalItems", "Your own things on the same accounts",
              "Do you also sell your own personal things on the same accounts? Those sales can be kept off the business's books and listed for your preparer.", p?.sells_personal_items)}
          </SettingGroup>
        )}
        <SettingGroup title="Where the work happens">
          <SettingSheet label="Places" multi empty="None picked" hint="Pick all that apply. Working from home or driving to clients adds Home and mileage to the menu.">
            <fieldset disabled={!owner}>
              <legend className="visually-hidden">Where the work happens</legend>
              <div className="options">
                {locationChoices.map((c) => (
                  <label className="choice" key={c.value}><input type="checkbox" name="workLocations" value={c.value} defaultChecked={locations.includes(c.value)} /> {c.label}</label>
                ))}
              </div>
            </fieldset>
          </SettingSheet>
        </SettingGroup>
        {owner ? <div className="submit-bar"><button className="primary" type="submit">Save answers</button></div>
          : <p className="hint">Only an owner can change these.</p>}
        <p className="hint setting-group-foot">Pages taken off the menu keep everything recorded in them. Change an answer back to bring a page back.</p>
      </form>
    </>
  );
}
