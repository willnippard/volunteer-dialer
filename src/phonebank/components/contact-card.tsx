"use client";

import { useEffect, useState } from "react";
import { CallScript } from "@/phonebank/components/call-script";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export interface PublicContact {
  id: string;
  firstName: string;
  lastName: string;
  memberStatus: string | null;
  preferredLanguage: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  // Resolved server-side by publicContact(); null when the province is unknown.
  timezone: string | null;
  tags: string[];
}

interface ContactCardProps {
  contact: PublicContact;
  disabled: boolean;
  skipping: boolean;
  onCall: () => void;
  onSkip: () => void;
  callScript: string;
  dictionary?: Dictionary;
}

function formatLocation(city: string | null, province: string | null, unknown: string): string {
  if (city && province) return `${city}, ${province}`;
  return city || province || unknown;
}

// Donor info is hidden from the UI entirely for now (org-wide decision,
// not permanent) -- the three donation-tier tags are filtered out here
// "behind the scenes" rather than deleted from contact.tags (the DB value
// is untouched). SHOW_PRIOR_DONOR_TAG is the one-line flip to surface a
// single "Prior donor" pill instead of hiding them outright, once donor
// info is ready to show again.
const DONOR_TIER_TAGS = new Set(["Donor - Small", "Donor - Medium", "Donor - Large"]);
const SHOW_PRIOR_DONOR_TAG = false;

function displayTags(tags: string[]): string[] {
  const rest = tags.filter((tag) => !DONOR_TIER_TAGS.has(tag));
  const hasDonorTier = rest.length !== tags.length;
  return hasDonorTier && SHOW_PRIOR_DONOR_TAG ? ["Prior donor", ...rest] : rest;
}

interface ContactSummaryProps {
  contact: PublicContact;
  eyebrow: string;
  dictionary?: Dictionary;
}

const LOCAL_TIME_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = {
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

// Ticks once a minute so the displayed time stays current for as long as the
// card is on screen (through review, an active call, and the feedback step),
// without re-rendering the whole tree every second like the in-call timer.
function useLocalTime(timezone: string | null, intlLocale: string): string | null {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!timezone) return;
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, [timezone]);

  if (!timezone) return null;
  return new Intl.DateTimeFormat(intlLocale, { timeZone: timezone, ...LOCAL_TIME_FORMAT_OPTIONS }).format(now);
}

// Shared with the in-call and post-call views (Dialer) so the volunteer never
// loses sight of who they're talking to once a call starts.
export function ContactSummary({
  contact,
  eyebrow,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: ContactSummaryProps) {
  const strings = dictionary.contactCard;
  const tags = displayTags(contact.tags);
  const localTime = useLocalTime(contact.timezone, dictionary.common.intlLocale);
  return (
    <div className="contact-summary">
      <p className="eyebrow">{eyebrow}</p>
      <h2>
        {contact.firstName} {contact.lastName}
      </h2>
      <dl className="contact-card-details">
        <div>
          <dt>{strings.memberStatusLabel}</dt>
          <dd>{contact.memberStatus || strings.unknown}</dd>
        </div>
        <div>
          <dt>{strings.locationLabel}</dt>
          <dd>{formatLocation(contact.city, contact.province, strings.unknown)}</dd>
        </div>
        <div>
          <dt>{strings.ridingLabel}</dt>
          <dd>{contact.riding || strings.unknown}</dd>
        </div>
        <div>
          <dt>{strings.preferredLanguageLabel}</dt>
          <dd>{contact.preferredLanguage || strings.unknown}</dd>
        </div>
        {localTime ? (
          <div>
            <dt>{strings.currentLocalTimeLabel}</dt>
            <dd>{localTime}</dd>
          </div>
        ) : null}
      </dl>
      {tags.length > 0 ? (
        <div className="contact-tags">
          <p className="eyebrow">{strings.tagsEyebrow}</p>
          <ul className="tag-list">
            {tags.map((tag) => (
              <li key={tag} className="tag-pill">
                {tag}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function ContactCard({
  contact,
  disabled,
  skipping,
  onCall,
  onSkip,
  callScript,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: ContactCardProps) {
  const strings = dictionary.contactCard;
  return (
    <div className="contact-card">
      <ContactSummary contact={contact} eyebrow={strings.eyebrow} dictionary={dictionary} />
      <CallScript script={callScript} dictionary={dictionary} />
      <div className="contact-card-actions">
        <button
          className="button button--primary button--call"
          type="button"
          disabled={disabled}
          onClick={onCall}
        >
          {strings.callButton}
        </button>
        <button className="button button--quiet" type="button" disabled={disabled} onClick={onSkip}>
          {skipping ? strings.skippingButton : strings.skipButton}
        </button>
      </div>
    </div>
  );
}
