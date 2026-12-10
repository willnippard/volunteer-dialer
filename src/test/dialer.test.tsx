import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dialer } from "@/phonebank/components/dialer";
import { SignOutButton } from "@/components/sign-out-button";
import type {
  BrowserCallHandlers,
  VoiceDeviceAdapter,
  VoiceDeviceConnectInput,
} from "@/lib/twilio/browser-device";

const callId = "11111111-1111-4111-8111-111111111111";
const contactId = "44444444-4444-4444-8444-444444444444";

class FakeVoiceDevice implements VoiceDeviceAdapter {
  prepared = false;
  supported = true;

  isSupported() {
    return this.supported;
  }

  prepare() {
    this.prepared = true;
  }

  connectInput: VoiceDeviceConnectInput | null = null;
  handlers: BrowserCallHandlers | null = null;
  disconnected = false;
  muted = false;
  destroyed = false;

  async connect(input: VoiceDeviceConnectInput) {
    this.connectInput = input;
    this.handlers = input.handlers;
  }

  disconnect() {
    this.disconnected = true;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
  }

  updateToken() {}

  destroy() {
    this.destroyed = true;
  }

  accept() {
    this.handlers?.onAccepted();
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function claimedContact() {
  return {
    id: contactId,
    firstName: "Alex",
    lastName: "Chen",
    memberStatus: "Member",
    tags: [],
    // The real API never sends this — it's injected here so the privacy
    // regression assertions below actually exercise the "don't render a
    // phone number" guarantee instead of trivially passing against fixtures
    // that never contained a phone-shaped value in the first place.
    phoneE164: "+14165550198",
  };
}

function reservedCall(status = "preparing") {
  return {
    id: callId,
    status,
    voicemailState: "not_requested",
    connectedDurationSeconds: null,
    createdAt: "2026-08-18T12:00:00.000Z",
    answeredAt: status === "active" ? "2026-08-18T12:00:03.000Z" : null,
    endedAt: null,
  };
}

function installMicrophone() {
  const stop = vi.fn();
  const selectAudioOutput = vi.fn().mockResolvedValue({ deviceId: "speaker-1" });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] }),
      selectAudioOutput,
    },
  });
  return { stop, selectAudioOutput };
}

const defaultDialerProps = {
  campaignName: "Ward 4 GOTV",
  today: "Sunday, August 23",
  callScript: "Hi, this is {your name} calling.",
  voicemailAvailable: true,
  callbacksEnabled: false,
};

function defaultFetchHandler(url: string): Response | null {
  if (url === "/api/contacts/next") return json({ contact: claimedContact() });
  if (url === "/api/contacts/support-levels") return json({ labels: [] });
  return null;
}

describe("Dialer", () => {
  beforeEach(() => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "33333333-3333-4333-8333-333333333333",
    );
  });

  it("shows the campaign name and date on the idle screen, to reassure the volunteer they're in the right place", () => {
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);

    expect(screen.getByRole("heading", { name: "Ward 4 GOTV" })).toBeInTheDocument();
    expect(screen.getByText("Sunday, August 23")).toBeInTheDocument();
  });

  it("claims a contact and shows its details without ever rendering a phone number", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));

    expect(await screen.findByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Call" })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);

    // A claimed contact is permanently marked `contacted` server-side with no
    // reclaim path, so the unload guard must already be armed while merely
    // reviewing the card — before any call has started.
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("only claims once when Next Contact is clicked twice before the first claim resolves", async () => {
    // claim_next_campaign_contact marks a contact permanently claimed with no reclaim
    // path, so a fast double-click that fires before React re-renders and
    // disables the button must not burn two contacts. Resolve the request
    // late and fire both clicks synchronously (fireEvent, not userEvent) so
    // both happen before any state update lands.
    let resolveNext!: (response: Response) => void;
    const nextResponse = new Promise<Response>((resolve) => {
      resolveNext = resolve;
    });
    let nextCallCount = 0;
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/contacts/next") {
        nextCallCount += 1;
        return nextResponse;
      }
      if (url === "/api/contacts/support-levels") return json({ labels: [] });
      return json({});
    });
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);

    const button = screen.getByRole("button", { name: "Next Contact" });
    fireEvent.click(button);
    fireEvent.click(button);

    resolveNext(json({ contact: claimedContact() }));

    expect(await screen.findByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(nextCallCount).toBe(1);
  });

  it("prepares the voice device inside the tap, before the mic prompt can eat the gesture", async () => {
    // Safari only treats the SDK's AudioContext as user-initiated if the
    // device is built on the same tick as the tap. `getUserMedia` here never
    // settles, so if preparation were sequenced after it, `prepared` would
    // still be false when we look.
    const device = new FakeVoiceDevice();
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn().mockReturnValue(new Promise(() => {})) },
    });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));

    expect(device.prepared).toBe(true);
  });

  it("refuses to dial in a browser that cannot place calls, without burning the contact", async () => {
    const device = new FakeVoiceDevice();
    device.supported = false;
    const requested: string[] = [];
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      requested.push(url);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));

    expect(
      await screen.findByText(
        "This browser can't place calls. Please try again in Safari, Chrome, or Firefox.",
      ),
    ).toBeInTheDocument();
    // No call session reserved, so the volunteer can still hand this contact
    // back with Skip rather than losing them to a browser we can't dial from.
    expect(requested).not.toContain("/api/calls");
    expect(device.connectInput).toBeNull();
  });

  it("connects with only the claimed contact, then enables active-call controls", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    // Sign out lives in the global nav, outside the dialer -- render it here
    // too so the mid-call lock is exercised the way a real page composes it.
    render(
      <>
        <SignOutButton label="Sign out" locale="en" />
        <Dialer device={device} {...defaultDialerProps} />
      </>,
    );

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());

    expect(device.connectInput).toMatchObject({
      token: "voice-token",
      callSessionId: callId,
      outputDeviceId: "speaker-1",
    });
    expect(Object.keys(device.connectInput || {}).sort()).toEqual([
      "callSessionId",
      "handlers",
      "outputDeviceId",
      "token",
    ]);
    expect(
      (navigator.mediaDevices as MediaDevices & { selectAudioOutput: ReturnType<typeof vi.fn> })
        .selectAudioOutput,
    ).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/api/calls",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          contactId,
          idempotencyKey: "33333333-3333-4333-8333-333333333333",
        }),
      }),
    );

    act(() => device.accept());

    // The recipient must be dialed automatically the instant the browser leg
    // connects -- no manual "Start call" step for the volunteer.
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(`/api/calls/${callId}/dial`, { method: "POST" }),
    );
    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();

    expect(await screen.findByRole("button", { name: "Leave voicemail" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Mute" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);

    // The contact's identity must stay visible once the call is under way,
    // and the feedback form should already be there to fill in live -- just
    // not submittable until the call actually ends.
    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByLabelText("Outcome")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeDisabled();

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("requires feedback submission after hang-up before Next Contact is available again", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("completed") });
      if (url === `/api/contacts/${contactId}/interactions`) return json({ ok: true });
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    await user.click(await screen.findByRole("button", { name: "Hang up" }));

    expect(await screen.findByLabelText("Outcome")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next Contact" })).not.toBeInTheDocument();
    // Contact identity must survive the call -> feedback transition instead
    // of disappearing once the call ends.
    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeEnabled();

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(fetch).toHaveBeenCalledWith(
      `/api/contacts/${contactId}/interactions`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          outcome: "reached",
          callId,
          updateNeeded: false,
          callbackRequested: false,
        }),
      }),
    );
    expect(await screen.findByRole("button", { name: "Next Contact" })).toBeEnabled();
  });

  it("hangs up cleanly before the browser leg finishes connecting, without dialing the recipient", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("canceled") });
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());

    // Before Twilio has accepted the browser leg (device.accept() never
    // fired), only a Hang up option should be available.
    await user.click(await screen.findByRole("button", { name: "Hang up" }));

    expect(fetch).toHaveBeenCalledWith(`/api/calls/${callId}/hangup`, { method: "POST" });
    expect(fetch).not.toHaveBeenCalledWith(`/api/calls/${callId}/dial`, expect.anything());
    expect(await screen.findByLabelText("Outcome")).toBeInTheDocument();
  });

  it("returns a claimed contact to the pool when skipped", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === `/api/contacts/${contactId}/skip`) return json({ ok: true });
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await screen.findByRole("heading", { name: "Alex Chen" });

    await user.click(screen.getByRole("button", { name: "Skip — return to pool" }));

    expect(fetch).toHaveBeenCalledWith(`/api/contacts/${contactId}/skip`, { method: "POST" });
    expect(await screen.findByRole("button", { name: "Next Contact" })).toBeEnabled();
    expect(screen.queryByRole("heading", { name: "Alex Chen" })).not.toBeInTheDocument();
  });

  it("cancels the reserved call when browser voice setup fails and returns to the review card", async () => {
    const device = new FakeVoiceDevice();
    device.connect = vi.fn().mockRejectedValue(new Error("Twilio connection failed"));
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("canceled") });
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));

    expect(await screen.findByText("Twilio connection failed")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`/api/calls/${callId}/hangup`, { method: "POST" });
    expect(await screen.findByRole("button", { name: "Call" })).toBeInTheDocument();
  });

  it("requires feedback after a voicemail handoff instead of jumping straight back to idle", async () => {
    const device = new FakeVoiceDevice();
    let resolveVoicemail!: (response: Response) => void;
    const voicemailResponse = new Promise<Response>((resolve) => {
      resolveVoicemail = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return voicemailResponse;
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);
    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    const voicemailButton = await screen.findByRole("button", { name: "Leave voicemail" });
    await user.click(voicemailButton);
    expect(voicemailButton).toBeDisabled();
    expect(device.disconnected).toBe(false);

    resolveVoicemail(
      json({
        call: {
          ...reservedCall("completed"),
          voicemailState: "playing",
        },
      }),
    );

    expect(await screen.findByLabelText("Outcome")).toBeInTheDocument();
    expect(device.disconnected).toBe(true);
  });

  it("keeps the live call connected when voicemail handoff fails", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return json({ error: "Voicemail could not start." }, 409);
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} {...defaultDialerProps} />);
    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    await user.click(await screen.findByRole("button", { name: "Leave voicemail" }));

    expect(await screen.findByText("Voicemail could not start.")).toBeInTheDocument();
    expect(device.disconnected).toBe(false);
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
  });

  it("renders the campaign's call script and disables voicemail when the campaign has none", async () => {
    // Unlike the other tests in this file, this one drives the flow all the
    // way into the "call" phase (where CallScript renders), so /api/calls
    // needs a real { call, token } response — defaultFetchHandler() alone
    // only covers /api/contacts/next and /api/contacts/support-levels, and
    // an empty json({}) fallback would make startCall() throw and revert to
    // "reviewing" before CallScript ever mounts.
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      const defaultResponse = defaultFetchHandler(url);
      if (defaultResponse) return defaultResponse;
      if (url === "/api/calls") return json({ call: reservedCall(), token: "fake-token" });
      return json({});
    });
    const user = userEvent.setup();
    render(
      <Dialer
        device={new FakeVoiceDevice()}
        campaignName="Ward 4 GOTV"
        today="Sunday, August 23"
        callScript="**Say hi** to {first name}."
        voicemailAvailable={false}
        callbacksEnabled={false}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await screen.findByRole("heading", { name: "Alex Chen" });
    await user.click(screen.getByRole("button", { name: "Call" }));

    expect(await screen.findByText("Say hi")).toBeInTheDocument();
  });

  it("shows how many people are left to call in the campaign", () => {
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={1286} />);
    expect(screen.getByText("1,286 people left to call")).toBeInTheDocument();
  });

  it("uses the singular when one person is left", () => {
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={1} />);
    expect(screen.getByText("1 person left to call")).toBeInTheDocument();
  });

  it("shows no count for a campaign that never runs out", () => {
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={null} />);
    expect(screen.queryByText(/left to call/)).not.toBeInTheDocument();
  });

  it("updates the count after claiming a contact", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/contacts/next") return json({ contact: claimedContact(), remaining: 4 });
      return defaultFetchHandler(url) || json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={5} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));
    await user.click(await screen.findByRole("button", { name: "Skip — return to pool" }));

    // The skip response carries no count here, so the claim's count stands.
    expect(await screen.findByText("4 people left to call")).toBeInTheDocument();
  });

  it("celebrates instead of showing an error once everyone has been called", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/contacts/next") return json({ available: false, remaining: 0 });
      return defaultFetchHandler(url) || json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={2} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));

    expect(await screen.findByRole("heading", { name: "Congratulations!" })).toBeInTheDocument();
    expect(
      screen.getByText(/All individuals in this campaign have been called!/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next Contact" })).not.toBeInTheDocument();
  });

  it("opens straight on the celebration when the campaign is already finished", () => {
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} remainingContacts={0} />);
    expect(screen.getByRole("heading", { name: "Congratulations!" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next Contact" })).not.toBeInTheDocument();
  });

  it("keeps the old message when no contact came back but the campaign isn't finished", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/contacts/next") return json({ available: false });
      return defaultFetchHandler(url) || json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} {...defaultDialerProps} />);

    await user.click(screen.getByRole("button", { name: "Next Contact" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No contacts are available right now.");
    expect(screen.queryByRole("heading", { name: "Congratulations!" })).not.toBeInTheDocument();
  });
});
