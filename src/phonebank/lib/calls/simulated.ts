import { randomUUID } from "node:crypto";
import type { VolunteerSession } from "@/lib/auth/session";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import type { CallRepository, VoiceProvider } from "@/phonebank/lib/calls/service";
import type { CallSession } from "@/phonebank/lib/calls/domain";
import { createTwilioVoiceProvider } from "@/phonebank/lib/calls/twilio-provider";
import { createVoiceToken } from "@/lib/twilio/token";

// Simulated calls, for demo and training campaigns: the dialer goes through
// every step -- reserve, connect, ring, answer, hang up or leave a voicemail,
// feedback -- but nothing is ever placed through Twilio, so no number is
// dialed and nothing is billed. The call record is real; only the phone line
// is pretend.

// Handed to the browser in place of a Twilio access token. The simulated
// device never reads it; a real device given it would fail to connect.
export const SIMULATED_TOKEN = "simulated";

// How long a simulated call rings before it's "answered".
export const SIMULATED_RING_MS = 3000;

export function simulatedVoiceProvider(): VoiceProvider {
  return {
    // In Twilio's call-SID shape because call_audit only accepts that shape;
    // it's random and never sent to Twilio. The campaign, not the SID, is
    // what marks the call as simulated.
    async createRecipientCall() {
      return { sid: `CA${randomUUID().replace(/-/g, "")}` };
    },
    async endCall() {},
    async redirectCall() {},
  };
}

// The one switch between pretend and real: everything that would reach
// Twilio for a call goes through these two.
export async function voiceProviderForCampaign(
  campaign: Pick<Campaign, "orgId" | "simulateCalls">,
): Promise<VoiceProvider> {
  return campaign.simulateCalls ? simulatedVoiceProvider() : createTwilioVoiceProvider(campaign.orgId);
}

export async function voiceTokenForCampaign(
  sessionId: string,
  campaign: Pick<Campaign, "orgId" | "simulateCalls">,
): Promise<string> {
  return campaign.simulateCalls ? SIMULATED_TOKEN : createVoiceToken(sessionId, campaign.orgId);
}

// For routes that act on a call already under way, which know only the
// session. A campaign deleted mid-call falls back to a real call in the
// session's organization -- what every call was before simulation existed.
export async function callSettingsForSession(
  session: VolunteerSession,
): Promise<Pick<Campaign, "orgId" | "simulateCalls">> {
  const campaign = await new SupabaseCampaignRepository().findById(session.campaignId);
  return campaign ?? { orgId: session.orgId, simulateCalls: false };
}

// A real call is answered when Twilio's status webhook says so. A simulated
// one has no webhook, so the dialer's status poll answers it once it has rung
// for a few seconds.
export async function advanceSimulatedCall(
  call: CallSession,
  repository: CallRepository,
  now: Date = new Date(),
): Promise<boolean> {
  if (call.status !== "ringing") return false;
  if (now.getTime() - new Date(call.updatedAt).getTime() < SIMULATED_RING_MS) return false;
  await repository.transition(call.id, "active", { answeredAt: now.toISOString() });
  return true;
}
