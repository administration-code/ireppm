import Link from "next/link";
import { SITE } from "@/lib/site";
import { PAYMENT_INFO } from "@/lib/payment-info";
import RichText from "@/components/RichText";
import { resourceBlocks } from "@/lib/resources-server";

// Staff edit some blocks on Settings → Resources Page; refresh at least every few minutes.
export const revalidate = 300;

export const metadata = {
  title: "Resources for Tenants and Landlords",
  description: "Ontario rental rules, Landlord and Tenant Board forms, paying rent with PayProp, and how to raise a concern with IRep Property Management.",
};

const A = ({ href, children }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {children}
  </a>
);

export default async function ResourcesPage() {
  const blocks = await resourceBlocks();
  const Block = ({ k, level = 3 }) => {
    const b = blocks[k];
    const H = level === 2 ? "h2" : "h3";
    return (
      <>
        <H id={k.replace("resources.", "")}>{b.title}</H>
        <RichText text={b.text} />
      </>
    );
  };
  return (
    <section className="block">
      <div className="wrap">
        <div className="prose">
          <span className="eyebrow">Resources</span>
          <h1>Helpful Information for Tenants and Landlords</h1>
          <p>
            Renting in Ontario is governed by the <i>Residential Tenancies Act</i> and handled by the Landlord and Tenant Board (LTB).
            These links go to the official sources. If you&apos;re not sure what applies to you, ask us, or get independent legal advice.
          </p>

          <h2 id="working-with-us">Working With IRep</h2>
          <Block k="resources.who" />
          <Block k="resources.response" />
          <Block k="resources.security" />

          <h2 id="tenants">For Tenants</h2>
          <Block k="resources.tenant_portal" />
          <h3>Your Rights and Responsibilities</h3>
          <ul>
            <li>
              <A href="https://www.ontario.ca/page/renting-ontario-your-rights">Renting in Ontario: your rights</A> (Government of Ontario)
            </li>
            <li>
              <A href="https://www.ontario.ca/page/guide-ontarios-standard-lease">Guide to Ontario&apos;s standard lease</A>
            </li>
            <li>
              <A href="https://tribunalsontario.ca/ltb/">Landlord and Tenant Board</A>: brochures, how hearings work, and{" "}
              <A href="https://tribunalsontario.ca/ltb/forms/">LTB forms</A>
            </li>
            <li>
              <A href="https://www.ontario.ca/page/residential-rent-increase-guideline">Rent increase guideline</A>: how much rent can go up each year
            </li>
          </ul>

          <h3>Paying Rent</h3>
          <p>
            <b>{PAYMENT_INFO.preferred} is our preferred way to pay.</b> {PAYMENT_INFO.preferredSteps.join(" ")} Learn about{" "}
            <A href="https://payprop.com/ca">PayProp</A>.
          </p>
          <p id="pad">
            <b>Pay automatically (PAD).</b> You can have your rent taken from your bank account automatically through PayProp, on the day
            it&apos;s due. Sign-up is open now and automatic payments start February 1, 2027: sign up by January 15 to start with the February
            rent. Sign up in your <Link href="/account#pad">tenant portal</Link> under Pay Rent Automatically (PAD):
            your details are filled in, you add your bank details and sign online. Never email a PAD form or void cheque.
          </p>
          <p>{PAYMENT_INFO.fallbackNote}</p>

          <h3>Tenant Insurance</h3>
          <p>
            Our leases require tenant insurance. It protects your belongings and covers you if you accidentally damage the home or someone is
            hurt there; the landlord&apos;s insurance doesn&apos;t cover you. Upload proof in your <Link href="/account">account</Link> within a
            week of moving in.
          </p>

          <h3>Repairs and Emergencies</h3>
          <ul>
            <li>
              Report repairs from your <Link href="/account">account</Link>, with photos. We&apos;ll arrange the work and tell you when someone
              is coming. We give 24 hours&apos; written notice before entering, except in an emergency.
            </li>
            <li>
              Emergencies (flooding, no heat in winter, a gas smell, fire, a break-in): call {SITE.emergency.name} right away at{" "}
              <a href={`tel:${SITE.emergency.phone.replace(/[^\d+]/g, "")}`}>{SITE.emergency.phone}</a>. If anyone is in danger, call 911 first.
            </li>
          </ul>

          <h3>Moving Out</h3>
          <ul>
            <li>
              To end your tenancy you must give at least 60 days&apos; written notice (form N9), ending on the last day of a rental period. You can
              start it from your <Link href="/account">account</Link>.
            </li>
            <li>
              Need to leave sooner? Ask in your account for an agreement to end the tenancy early (form N11). The landlord has to agree.
            </li>
            <li>When a fixed-term lease ends and you don&apos;t give notice, your tenancy continues month to month on the same terms.</li>
          </ul>

          <h2 id="landlords">For Landlords</h2>
          <Block k="resources.owner_portal" />
          <Block k="resources.owner_repairs" />
          <h3>Payout Banking Details</h3>
          <p>
            Upload a void cheque or direct deposit form in your <Link href="/owner#banking">owner portal</Link> under Payout Banking Details. We&apos;ll
            confirm by email once your payouts are set up in PayProp.
          </p>
          <h3>Rules and Guides</h3>
          <ul>
            <li>
              <A href="https://www.ontario.ca/page/renting-ontario-your-rights">Renting in Ontario: rights and responsibilities</A>
            </li>
            <li>
              <A href="https://www.ontario.ca/page/residential-rent-increase-guideline">Rent increase guideline</A> (units first occupied
              after November 15, 2018 are exempt)
            </li>
            <li>
              <A href="https://tribunalsontario.ca/ltb/">Landlord and Tenant Board</A> and{" "}
              <A href="https://tribunalsontario.ca/ltb/forms/">notices and applications</A>
            </li>
            <li>
              <A href="https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/t4036.html">CRA guide T4036: Rental Income</A>{" "}
              (your year-end summary in the owner portal is laid out to match form T776)
            </li>
          </ul>

          <h2 id="concerns">Questions, Concerns and Complaints</h2>
          <ol>
            <li>
              Start with us: email <a href={`mailto:${SITE.email}`}>{SITE.email}</a> or call <a href={`tel:${SITE.phone}`}>{SITE.phone}</a>.
              Tell us what happened and what you&apos;d like done. We aim to reply within 48 business hours.
            </li>
            <li>If it isn&apos;t resolved, ask for it to go to the owners of IRep Property Management, who will review it personally.</li>
            <li>
              For disputes about your tenancy (repairs, rent, ending a tenancy), you can apply to the{" "}
              <A href="https://tribunalsontario.ca/ltb/">Landlord and Tenant Board</A>.
            </li>
            <li>
              For property standards (heat, pests, unsafe conditions), you can also contact the{" "}
              <A href="https://www.citywindsor.ca/residents/311">City of Windsor through 311</A>.
            </li>
          </ol>

          <p className="small">This page is general information, not legal advice.</p>
        </div>
      </div>
    </section>
  );
}
