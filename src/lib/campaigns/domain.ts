import type { CampaignFormConfig } from "@/lib/campaigns/form-config";

export interface Campaign {
  id: string;
  name: string;
  slug: string;
  callScript: string;
  formConfig: CampaignFormConfig;
  isActive: boolean;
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
