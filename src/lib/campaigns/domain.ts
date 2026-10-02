export interface Campaign {
  id: string;
  name: string;
  slug: string;
  callScript: string;
  isActive: boolean;
  prioritizeDonors: boolean;
  deprioritizeMembers: boolean;
  repeatContacts: boolean;
  syncToQomon: boolean;
  callbacksEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignOwner {
  adminId: string;
  name: string;
}

export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
