import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Landing } from "@/phonebank/components/landing";
import type {
  BrowserCallHandlers,
  VoiceDeviceAdapter,
  VoiceDeviceConnectInput,
} from "@/lib/twilio/browser-device";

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

  async connect(input: VoiceDeviceConnectInput) {
    this.connectInput = input;
    this.handlers = input.handlers;
  }

  disconnect() {
    this.handlers?.onDisconnected();
  }

  setMuted() {}

  updateToken() {}

  destroy() {}

  accept() {
    this.handlers?.onAccepted();
  }
}

function json(data: unknown) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function installMicrophone() {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }) },
  });
}

describe("Landing", () => {
  it("starts the test call automatically on mount, so there's no idle 'Make a test call' step to click through", async () => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json({ token: "voice-token" })));
    const device = new FakeVoiceDevice();
    render(<Landing device={device} />);

    await waitFor(() => expect(device.connectInput).not.toBeNull());
    expect(screen.queryByRole("button", { name: "Make a test call" })).not.toBeInTheDocument();
  });

  it("shows the current test-call step as the page's own heading", async () => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json({ token: "voice-token" })));
    const device = new FakeVoiceDevice();
    render(<Landing device={device} />);

    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    expect(
      await screen.findByRole("heading", { name: "Step 1 of 2 — Speakers" }),
    ).toBeInTheDocument();
  });
});
