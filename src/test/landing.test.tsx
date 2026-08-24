import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Landing } from "@/components/landing";
import type {
  BrowserCallHandlers,
  VoiceDeviceAdapter,
  VoiceDeviceConnectInput,
} from "@/lib/twilio/browser-device";

class FakeVoiceDevice implements VoiceDeviceAdapter {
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
  it("offers a test call and a way into the tutorial", () => {
    render(<Landing />);

    expect(screen.getByRole("heading", { name: "Test your setup" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make a test call" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ready to get calling?" })).toHaveAttribute(
      "href",
      "/tutorial",
    );
  });

  it("hides the Ready-to-get-calling link while a test call is in progress", async () => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json({ token: "voice-token" })));
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<Landing device={device} />);

    await user.click(screen.getByRole("button", { name: "Make a test call" }));

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Ready to get calling?" })).not.toBeInTheDocument(),
    );
  });

  it("shows the current test-call step as the page's own heading", async () => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => json({ token: "voice-token" })));
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<Landing device={device} />);

    await user.click(screen.getByRole("button", { name: "Make a test call" }));
    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());

    expect(
      await screen.findByRole("heading", { name: "Step 1 of 2 — Speakers" }),
    ).toBeInTheDocument();
  });
});
