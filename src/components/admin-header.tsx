import Link from "next/link";
import { OrgSwitcher } from "@/components/org-switcher";
import type { StaffActor } from "@/lib/auth/actor";
import type { Organization } from "@/lib/organizations/domain";
import { suiteUrl } from "@/lib/origins";

export function AdminHeader({
  title,
  actor,
  organization,
  organizations,
}: {
  title: string;
  actor: StaffActor;
  organization: Organization;
  organizations: Organization[];
}) {
  return (
    <div className="admin-header">
      <div>
        <p className="eyebrow">{organization.name}</p>
        <h1 className="admin-title">{title}</h1>
      </div>
      <div className="admin-header__tools">
        {actor.isSuperAdmin ? (
          <Link className="back-link" href={suiteUrl("/platform")}>
            Platform: all organizations
          </Link>
        ) : null}
        {organizations.length > 1 ? (
          <OrgSwitcher
            organizations={organizations.map((org) => ({ id: org.id, name: org.name }))}
            currentOrgId={organization.id}
          />
        ) : null}
      </div>
    </div>
  );
}
