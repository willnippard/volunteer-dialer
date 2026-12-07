import type { Volunteer, VolunteerSuggestion } from "@/lib/volunteers/domain";
import type { VolunteerRepository } from "@/lib/volunteers/service";

// An in-memory VolunteerRepository for tests. Suggestions use a crude
// shared-prefix score standing in for pg_trgm similarity; the ordering rules
// (roster first, roster-only for roster campaigns, aliases never suggested)
// match suggest_volunteers.
export class FakeVolunteerRepository implements VolunteerRepository {
  volunteers: Volunteer[] = [];
  roster: Array<{ campaignId: string; volunteerId: string; addedByStaffId: string | null }> = [];
  touched: string[] = [];
  merges: Array<{ orgId: string; sourceId: string; targetId: string }> = [];
  private nextId = 1;

  add(orgId: string, displayName: string, nameKey: string, mergedIntoId: string | null = null): Volunteer {
    const volunteer: Volunteer = {
      id: `vol-${this.nextId++}`,
      orgId,
      displayName,
      nameKey,
      mergedIntoId,
      lastSeenAt: null,
      createdAt: new Date().toISOString(),
    };
    this.volunteers.push(volunteer);
    return volunteer;
  }

  async findById(id: string) {
    return this.volunteers.find((v) => v.id === id) ?? null;
  }

  async resolve(id: string) {
    const volunteer = await this.findById(id);
    return volunteer?.mergedIntoId ? this.findById(volunteer.mergedIntoId) : volunteer;
  }

  async findByNameKey(orgId: string, key: string) {
    return this.volunteers.find((v) => v.orgId === orgId && v.nameKey === key) ?? null;
  }

  async create(orgId: string, displayName: string, nameKey: string) {
    return (await this.findByNameKey(orgId, nameKey)) ?? this.add(orgId, displayName, nameKey);
  }

  async touch(id: string) {
    this.touched.push(id);
  }

  async suggest(orgId: string, campaignId: string, key: string, rosterOnly: boolean, limit: number) {
    const score = (a: string, b: string) => {
      let shared = 0;
      while (shared < Math.min(a.length, b.length) && a[shared] === b[shared]) shared++;
      return shared / Math.max(a.length, b.length);
    };
    const results: Array<VolunteerSuggestion & { score: number }> = [];
    for (const volunteer of this.volunteers) {
      if (volunteer.orgId !== orgId || volunteer.mergedIntoId) continue;
      const onRoster = await this.isOnRoster(campaignId, volunteer.id);
      const s = score(volunteer.nameKey, key);
      if (rosterOnly ? onRoster : s >= 0.3) {
        results.push({ volunteerId: volunteer.id, displayName: volunteer.displayName, onRoster, score: s });
      }
    }
    return results
      .sort((a, b) => Number(b.onRoster) - Number(a.onRoster) || b.score - a.score)
      .slice(0, limit)
      .map(({ volunteerId, displayName, onRoster }) => ({ volunteerId, displayName, onRoster }));
  }

  async isOnRoster(campaignId: string, volunteerId: string) {
    return this.roster.some((entry) => entry.campaignId === campaignId && entry.volunteerId === volunteerId);
  }

  async addToRoster(campaignId: string, volunteerId: string, addedByStaffId: string | null) {
    if (!(await this.isOnRoster(campaignId, volunteerId))) this.roster.push({ campaignId, volunteerId, addedByStaffId });
  }

  async removeFromRoster(campaignId: string, volunteerId: string) {
    this.roster = this.roster.filter((e) => !(e.campaignId === campaignId && e.volunteerId === volunteerId));
  }

  async listRoster(campaignId: string) {
    return this.volunteers
      .filter((v) => !v.mergedIntoId && this.roster.some((e) => e.campaignId === campaignId && e.volunteerId === v.id))
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async listByOrg(orgId: string) {
    return this.volunteers.filter((v) => v.orgId === orgId && !v.mergedIntoId);
  }

  async merge(orgId: string, sourceId: string, targetId: string) {
    this.merges.push({ orgId, sourceId, targetId });
  }
}
