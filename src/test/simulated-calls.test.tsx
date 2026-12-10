import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const createTwilioVoiceProvider = vi.fn(async () => {
  throw new Error("Twilio must not be reached for a simulated call");
});
const createVoiceToken = vi.fn(async () => "real-twilio-token");
vi.mock("@/phonebank/lib/calls/twilio-provider", () => ({ createTwilioVoiceProvider }));
vi.mock("@/lib/twilio/token", () => ({ createVoiceToken }));

const { Dialer } = await import("@/phonebank/components/dialer");
const {
  advanceSimulatedCall,
  SIMULATED_RING_MS,
  SIMULATED_TOKEN,
  simulatedVoiceProvider,
  voiceProviderForCampaign,
  voiceTokenForCampaign,
} = await import("@/phonebank/lib/calls/simulated");
const { SimulatedVoiceDevice } = await import("@/lib/twilio/simulated-device");

import type { CallSession } from "@/phonebank/lib/calls/domain";
import type { CallRepository } from "@/phonebank/lib/calls/service";

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function ringingCall(updatedAt: string): CallSession {
  return {
    id: "call-1",
    userId: "session-1",
    volunteerName: "Sam",
    contactId: "contact-1",
    destinationE164: "+16135550101",
    conferenceName: "call_x",
    status: "ringing",
    voicemailState: "not_requested",
    browserCallSid: null,
    recipientCallSid: "SIMULATED-x",
    connectedDurationSeconds: null,
    createdAt: updatedAt,
    updatedAt,
    answeredAt: null,
    endedAt: null,
  };
}

function recordingRepository() {
  const transitions: unknown[][] = [];
  const repository = { transition: async (...args: unknown[]) => void transitions.push(args) } as unknown as CallRepository;
  return { repository, transitions };
}

describe("simulated calls on the server", () => {
  it("never reaches Twilio for a simulated campaign", async () => {
    const provider = await voiceProviderForCampaign({ orgId: "org-a", simulateCalls: true });
    expect(await provider.createRecipientCall({ sessionId: "s", destinationE164: "+16135550101", conferenceName: "c" })).toEqual({
      sid: expect.stringMatching(/^CA[0-9a-f]{32}$/),
    });
    await provider.endCall("CA0");
    await provider.redirectCall("CA0", "<Response/>");
    expect(await voiceTokenForCampaign("session-1", { orgId: "org-a", simulateCalls: true })).toBe(SIMULATED_TOKEN);
    expect(createTwilioVoiceProvider).not.toHaveBeenCalled();
    expect(createVoiceToken).not.toHaveBeenCalled();
  });

  it("uses the organization's Twilio for a real campaign", async () => {
    await expect(voiceProviderForCampaign({ orgId: "org-a", simulateCalls: false })).rejects.toThrow();
    expect(createTwilioVoiceProvider).toHaveBeenCalledWith("org-a");
    expect(await voiceTokenForCampaign("session-1", { orgId: "org-a", simulateCalls: false })).toBe("real-twilio-token");
  });

  it("answers a ringing call once it has rung long enough", async () => {
    const start = new Date("2026-12-08T12:00:00Z");
    const { repository, transitions } = recordingRepository();
    const call = ringingCall(start.toISOString());

    expect(await advanceSimulatedCall(call, repository, new Date(start.getTime() + SIMULATED_RING_MS - 1))).toBe(false);
    expect(transitions).toEqual([]);

    const answeredAt = new Date(start.getTime() + SIMULATED_RING_MS);
    expect(await advanceSimulatedCall(call, repository, answeredAt)).toBe(true);
    expect(transitions).toEqual([["call-1", "active", { answeredAt: answeredAt.toISOString() }]]);
  });

  it("leaves a call that isn't ringing alone", async () => {
    const { repository, transitions } = recordingRepository();
    const call = { ...ringingCall("2026-01-01T00:00:00Z"), status: "active" as const };
    expect(await advanceSimulatedCall(call, repository)).toBe(false);
    expect(transitions).toEqual([]);
  });

  it("stands in for the provider without a stored recording or a line", async () => {
    const provider = simulatedVoiceProvider();
    const first = await provider.createRecipientCall({ sessionId: "s", destinationE164: "+1", conferenceName: "c" });
    const second = await provider.createRecipientCall({ sessionId: "s", destinationE164: "+1", conferenceName: "c" });
    expect(first.sid).not.toBe(second.sid);
  });
});

describe("SimulatedVoiceDevice", () => {
  function handlers() {
    return {
      onAccepted: vi.fn(),
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onReconnecting: vi.fn(),
      onReconnected: vi.fn(),
      onTokenWillExpire: vi.fn(),
    };
  }

  it("connects after a moment, then reports the hang-up as a disconnect", async () => {
    vi.useFakeTimers();
    const device = new SimulatedVoiceDevice();
    const events = handlers();
    await device.connect({ token: SIMULATED_TOKEN, callSessionId: "s", handlers: events });
    expect(events.onAccepted).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(events.onAccepted).toHaveBeenCalledOnce();

    device.disconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.onDisconnected).toHaveBeenCalledOnce();

    // A second hang-up has nothing left to disconnect.
    device.disconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.onDisconnected).toHaveBeenCalledOnce();
  });

  it("fires nothing once destroyed", async () => {
    vi.useFakeTimers();
    const device = new SimulatedVoiceDevice();
    const events = handlers();
    await device.connect({ token: SIMULATED_TOKEN, callSessionId: "s", handlers: events });
    device.destroy();
    await vi.advanceTimersByTimeAsync(5000);
    expect(events.onAccepted).not.toHaveBeenCalled();
  });
});

describe("the dialer in practice mode", () => {
  it("says calls are simulated and never asks for the microphone", async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        const body = (data: unknown) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
        if (url === "/api/contacts/next") return body({ contact: { id: "contact-1", firstName: "Alex", lastName: "Chen", tags: [] } });
        if (url === "/api/contacts/support-levels") return body({ labels: [] });
        if (url === "/api/calls") {
          return body({
            call: { id: "call-1", status: "preparing", voicemailState: "not_requested", connectedDurationSeconds: null, createdAt: "", answeredAt: null, endedAt: null },
            token: SIMULATED_TOKEN,
          });
        }
        if (url.endsWith("/dial")) {
          return body({ call: { id: "call-1", status: "ringing", voicemailState: "not_requested", connectedDurationSeconds: null, createdAt: "", answeredAt: null, endedAt: null } });
        }
        return body({});
      }),
    );

    const user = userEvent.setup();
    render(
      <Dialer
        campaignName="Spring Phone Bank"
        today="Tuesday"
        callScript=""
        voicemailAvailable
        callbacksEnabled={false}
        simulatedCalls
      />,
    );

    expect(screen.getByRole("note")).toHaveTextContent(/simulated/i);
    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));

    // The simulated device connects on its own and the dialer dials.
    await waitFor(() => expect(requested).toContain("/api/calls/call-1/dial"), { timeout: 3000 });
    expect(getUserMedia).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
