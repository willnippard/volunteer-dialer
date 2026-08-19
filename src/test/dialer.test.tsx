import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Dialer } from "@/components/dialer";
import type {
  BrowserCallHandlers,
  VoiceDeviceAdapter,
  VoiceDeviceConnectInput,
} from "@/lib/twilio/browser-device";

const callId = "11111111-1111-4111-8111-111111111111";

class FakeVoiceDevice implements VoiceDeviceAdapter {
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

describe("Dialer", () => {
  beforeEach(() => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "33333333-3333-4333-8333-333333333333",
    );
  });

  it("formats a pasted Canadian number and blocks an invalid destination", async () => {
    const user = userEvent.setup();
    render(<Dialer device={new FakeVoiceDevice()} />);
    const input = screen.getByLabelText("Canadian phone number");
    const callButton = screen.getByRole("button", { name: "Start call" });

    await user.type(input, "2025550123");
    expect(callButton).toBeDisabled();

    await user.clear(input);
    await user.paste("4165550198");
    expect(input).toHaveValue("(416) 555-0198");
    expect(callButton).toBeEnabled();
  });

  it("connects with only the reserved session, then enables active-call controls", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);

    await user.type(screen.getByLabelText("Canadian phone number"), "4165550198");
    await user.click(screen.getByRole("button", { name: "Start call" }));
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

    act(() => device.accept());
    expect(await screen.findByRole("button", { name: "Leave voicemail" })).toBeEnabled();
    expect(screen.getByLabelText("Canadian phone number")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Mute" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();

    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("cancels the reserved session when browser voice setup fails", async () => {
    const device = new FakeVoiceDevice();
    device.connect = vi.fn().mockRejectedValue(new Error("Twilio connection failed"));
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/hangup")) return json({ call: reservedCall("canceled") });
      return json({});
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);

    await user.type(screen.getByLabelText("Canadian phone number"), "4165550198");
    await user.click(screen.getByRole("button", { name: "Start call" }));

    expect(await screen.findByText("Twilio connection failed")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(`/api/calls/${callId}/hangup`, { method: "POST" });
  });

  it("disconnects only after the server accepts voicemail handoff", async () => {
    const device = new FakeVoiceDevice();
    let resolveVoicemail!: (response: Response) => void;
    const voicemailResponse = new Promise<Response>((resolve) => {
      resolveVoicemail = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return voicemailResponse;
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);
    await user.type(screen.getByLabelText("Canadian phone number"), "4165550198");
    await user.click(screen.getByRole("button", { name: "Start call" }));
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
    expect(await screen.findByRole("button", { name: "Start call" })).toBeDisabled();
    expect(screen.getByLabelText("Canadian phone number")).toHaveValue("");
    expect(device.disconnected).toBe(true);
  });

  it("keeps the live call connected when voicemail handoff fails", async () => {
    const device = new FakeVoiceDevice();
    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input);
      if (url === "/api/calls") return json({ call: reservedCall(), token: "voice-token" });
      if (url.endsWith("/dial")) return json({ call: reservedCall("active") });
      if (url.endsWith("/voicemail")) return json({ error: "Voicemail could not start." }, 409);
      return json({ call: reservedCall("active") });
    });
    const user = userEvent.setup();
    render(<Dialer device={device} />);
    await user.type(screen.getByLabelText("Canadian phone number"), "4165550198");
    await user.click(screen.getByRole("button", { name: "Start call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    await user.click(await screen.findByRole("button", { name: "Leave voicemail" }));

    expect(await screen.findByText("Voicemail could not start.")).toBeInTheDocument();
    expect(device.disconnected).toBe(false);
    expect(screen.getByRole("button", { name: "Hang up" })).toBeEnabled();
  });
});
