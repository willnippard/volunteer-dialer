import { CallScript } from "@/components/call-script";

export interface PublicContact {
  id: string;
  firstName: string;
  lastName: string;
  memberStatus: string | null;
  preferredLanguage: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  tags: string[];
}

interface ContactCardProps {
  contact: PublicContact;
  disabled: boolean;
  skipping: boolean;
  onCall: () => void;
  onSkip: () => void;
  callScript: string;
}

function formatLocation(city: string | null, province: string | null): string {
  if (city && province) return `${city}, ${province}`;
  return city || province || "Unknown";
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
}

// Shared with the in-call and post-call views (Dialer) so the volunteer never
// loses sight of who they're talking to once a call starts.
export function ContactSummary({ contact, eyebrow }: ContactSummaryProps) {
  const tags = displayTags(contact.tags);
  return (
    <div className="contact-summary">
      <p className="eyebrow">{eyebrow}</p>
      <h2>
        {contact.firstName} {contact.lastName}
      </h2>
      <dl className="contact-card-details">
        <div>
          <dt>Member status</dt>
          <dd>{contact.memberStatus || "Unknown"}</dd>
        </div>
        <div>
          <dt>Location</dt>
          <dd>{formatLocation(contact.city, contact.province)}</dd>
        </div>
        <div>
          <dt>Riding</dt>
          <dd>{contact.riding || "Unknown"}</dd>
        </div>
        <div>
          <dt>Preferred language</dt>
          <dd>{contact.preferredLanguage || "Unknown"}</dd>
        </div>
      </dl>
      {tags.length > 0 ? (
        <div className="contact-tags">
          <p className="eyebrow">Tags</p>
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
}: ContactCardProps) {
  return (
    <div className="contact-card">
      <ContactSummary contact={contact} eyebrow="Next contact" />
      <CallScript script={callScript} />
      <div className="contact-card-actions">
        <button
          className="button button--primary button--call"
          type="button"
          disabled={disabled}
          onClick={onCall}
        >
          Call
        </button>
        <button className="button button--quiet" type="button" disabled={disabled} onClick={onSkip}>
          {skipping ? "Skipping" : "Skip — return to pool"}
        </button>
      </div>
    </div>
  );
}
