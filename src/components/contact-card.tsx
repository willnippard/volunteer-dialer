import { CallScript } from "@/components/call-script";

export interface PublicContact {
  id: string;
  firstName: string;
  lastName: string;
  totalDonations: number;
  memberStatus: string | null;
}

interface ContactCardProps {
  contact: PublicContact;
  disabled: boolean;
  onCall: () => void;
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(amount);
}

export function ContactCard({ contact, disabled, onCall }: ContactCardProps) {
  return (
    <div className="contact-card">
      <p className="eyebrow">Next contact</p>
      <h2>
        {contact.firstName} {contact.lastName}
      </h2>
      <dl className="contact-card-details">
        <div>
          <dt>Total donations</dt>
          <dd>{formatCurrency(contact.totalDonations)}</dd>
        </div>
        <div>
          <dt>Member status</dt>
          <dd>{contact.memberStatus || "Unknown"}</dd>
        </div>
      </dl>
      <CallScript />
      <button
        className="button button--primary button--call"
        type="button"
        disabled={disabled}
        onClick={onCall}
      >
        Call
      </button>
    </div>
  );
}
