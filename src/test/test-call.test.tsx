import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TestCall } from "@/phonebank/components/test-call";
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
  connectCount = 0;
  connectedSessionIds: string[] = [];
  handlers: BrowserCallHandlers | null = null;
  disconnected = false;
  destroyed = false;

  async connect(input: VoiceDeviceConnectInput) {
    this.connectInput = input;
    this.handlers = input.handlers;
    this.connectCount += 1;
    this.connectedSessionIds.push(input.callSessionId);
  }

  disconnect() {
    this.disconnected = true;
    this.handlers?.onDisconnected();
  }

  setMuted() {}

  updateToken() {}

  destroy() {
    this.destroyed = true;
  }

  accept() {
    this.handlers?.onAccepted();
  }

  volume(inputVolume: number) {
    this.handlers?.onVolume?.(inputVolume);
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installMicrophone(getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] })) {
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
}

async function reachSpeakerStep(device: FakeVoiceDevice, user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Make a test call" }));
  await waitFor(() => expect(device.connectInput).not.toBeNull());
  act(() => device.accept());
}

async function reachMicStep(device: FakeVoiceDevice, user: ReturnType<typeof userEvent.setup>) {
  await reachSpeakerStep(device, user);
  await user.click(screen.getByRole("button", { name: "Yes, I heard it" }));
  // Confirming heard hangs up the speaker-test call and connects a
  // separate, dedicated call for the mic check -- accept that second call.
  await waitFor(() => expect(device.connectCount).toBe(2));
  act(() => device.accept());
}

async function confirmMicCheck(device: FakeVoiceDevice) {
  vi.useFakeTimers();
  try {
    const start = Date.now();
    act(() => device.volume(0.3));
    vi.setSystemTime(start + 2100);
    act(() => device.volume(0.3));
    vi.setSystemTime(start + 4100);
    act(() => device.volume(0.3));
  } finally {
    vi.useRealTimers();
  }
}

describe("TestCall", () => {
  beforeEach(() => {
    installMicrophone();
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockImplementation(async () => json({ token: "voice-token" }));
  });

  it("starts a test call against the TEST_CALL sentinel, never a real call session", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await user.click(screen.getByRole("button", { name: "Make a test call" }));

    await waitFor(() => expect(device.connectInput).not.toBeNull());
    expect(device.connectInput).toMatchObject({ token: "voice-token", callSessionId: "TEST_CALL_SPEAKER" });
    expect(fetch).toHaveBeenCalledWith("/api/twilio/test-call-token", { method: "POST" });
  });

  it("connects the speaker-test call on its own when autoStart is set, without a click", async () => {
    const device = new FakeVoiceDevice();
    render(<TestCall device={device} autoStart />);

    await waitFor(() => expect(device.connectInput).not.toBeNull());
    expect(device.connectInput).toMatchObject({ token: "voice-token", callSessionId: "TEST_CALL_SPEAKER" });
    expect(screen.queryByRole("button", { name: "Make a test call" })).not.toBeInTheDocument();
  });

  it("only auto-starts once even if the component re-renders", async () => {
    const device = new FakeVoiceDevice();
    const { rerender } = render(<TestCall device={device} autoStart onActiveChange={() => {}} />);

    await waitFor(() => expect(device.connectCount).toBe(1));

    rerender(<TestCall device={device} autoStart onActiveChange={() => {}} />);
    rerender(<TestCall device={device} autoStart onActiveChange={() => {}} />);

    expect(device.connectCount).toBe(1);
  });

  it("reports active to a parent from the moment a call starts through to the end screen", async () => {
    const onActiveChange = vi.fn();
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} onActiveChange={onActiveChange} />);

    expect(onActiveChange).toHaveBeenLastCalledWith(false);

    await user.click(screen.getByRole("button", { name: "Make a test call" }));
    expect(onActiveChange).toHaveBeenLastCalledWith(true);

    await waitFor(() => expect(device.connectInput).not.toBeNull());
    act(() => device.accept());
    await user.click(screen.getByRole("button", { name: "Skip" }));

    // Still "active" -- Skip on the speaker step advances to the mic
    // check rather than ending outright, and even the end screen itself
    // has its own "Ready to get calling?" now, so the landing page's
    // separate copy of that link should stay hidden the whole way through.
    expect(onActiveChange).toHaveBeenLastCalledWith(true);
  });

  it("reports the current step to a parent as its own page title", async () => {
    const onTitleChange = vi.fn();
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} onTitleChange={onTitleChange} />);

    expect(onTitleChange).toHaveBeenLastCalledWith(null);

    await reachSpeakerStep(device, user);
    expect(onTitleChange).toHaveBeenLastCalledWith("Step 1 of 2 — Speakers");

    await user.click(screen.getByRole("button", { name: "Yes, I heard it" }));
    await waitFor(() => expect(device.connectCount).toBe(2));
    act(() => device.accept());
    expect(onTitleChange).toHaveBeenLastCalledWith("Step 2 of 2 — Mic check");

    await confirmMicCheck(device);
    await waitFor(() => expect(onTitleChange).toHaveBeenLastCalledWith("✓ Test complete"));
  });

  it("shows a two-step progress indicator that advances from Speakers to Mic check", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    const { container } = render(<TestCall device={device} />);

    await reachSpeakerStep(device, user);

    expect(screen.getByRole("list", { name: "Setup progress" })).toBeInTheDocument();
    const steps = () => container.querySelectorAll(".test-call-progress-step");
    expect(steps()[0].className).toContain("test-call-progress-step--active");
    expect(steps()[1].className).not.toContain("test-call-progress-step--active");
    expect(steps()[1].className).not.toContain("test-call-progress-step--done");

    await user.click(screen.getByRole("button", { name: "Yes, I heard it" }));
    await waitFor(() => expect(device.connectCount).toBe(2));
    act(() => device.accept());

    expect(steps()[0].className).toContain("test-call-progress-step--done");
    expect(steps()[1].className).toContain("test-call-progress-step--active");
  });

  it("asks whether the volunteer heard the message once Twilio accepts the browser leg", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachSpeakerStep(device, user);

    expect(await screen.findByText("Did you hear the test message?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Yes, I heard it" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Didn't hear it — try again" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Skip" })).toBeEnabled();
  });

  it("replays the message by disconnecting and reconnecting when it wasn't heard", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachSpeakerStep(device, user);
    await user.click(screen.getByRole("button", { name: "Didn't hear it — try again" }));

    expect(device.disconnected).toBe(true);
    await waitFor(() => expect(device.connectCount).toBe(2));
    expect(screen.queryByText("Call ended")).not.toBeInTheDocument();
  });

  it("moves to the mic-check step once the volunteer confirms they heard it", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    expect(screen.getByText("Say a few words out loud.")).toBeInTheDocument();
    expect(screen.queryByText("Did you hear the test message?")).not.toBeInTheDocument();
    expect(screen.getByRole("meter", { name: "Microphone input level" })).toBeInTheDocument();
  });

  it("hangs up the speaker-test call and connects a separate call for the mic check", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachSpeakerStep(device, user);
    await user.click(screen.getByRole("button", { name: "Yes, I heard it" }));

    // The speaker-test call is really hung up -- not reused/kept open --
    // before the dedicated mic-check call connects.
    expect(device.disconnected).toBe(true);
    await waitFor(() => expect(device.connectCount).toBe(2));
    expect(device.connectedSessionIds).toEqual(["TEST_CALL_SPEAKER", "TEST_CALL_MIC"]);
  });

  it("has no Next or Skip on the mic-check step, but keeps an early exit to Ready to get calling", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ready to get calling?" })).toHaveAttribute(
      "href",
      "/tutorial",
    );
    expect(screen.getByRole("button", { name: "Make another test call" })).toBeEnabled();
  });

  it("lets Skip on the speaker step jump straight to the mic check, same as confirming", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachSpeakerStep(device, user);
    await user.click(screen.getByRole("button", { name: "Skip" }));

    expect(device.disconnected).toBe(true);
    await waitFor(() => expect(device.connectCount).toBe(2));
    expect(device.connectedSessionIds).toEqual(["TEST_CALL_SPEAKER", "TEST_CALL_MIC"]);
  });

  it("shows the confirmed hint for a beat, then automatically finishes the call", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    const stillMidCall = () => screen.queryByText("Call ended");

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0.3));
      expect(stillMidCall()).not.toBeInTheDocument();

      vi.setSystemTime(start + 2100);
      act(() => device.volume(0.3));
      // Confirmed -- the volunteer should get to actually see the good
      // news, not have the call yanked out from under them the instant
      // the average crosses the threshold.
      expect(screen.getByText("✓ You're coming through great.")).toBeInTheDocument();
      expect(stillMidCall()).not.toBeInTheDocument();

      // The finish check rides the next volume sample rather than a
      // setTimeout, so it still fires on real elapsed time even if the
      // tab were backgrounded and its JS timers got throttled.
      vi.setSystemTime(start + 4100);
      act(() => device.volume(0.3));
    } finally {
      vi.useRealTimers();
    }

    expect(await screen.findByText("Call ended")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make another test call" })).toBeEnabled();
    // The heading already says "Test complete" at this point -- the step
    // indicator would just be stale/redundant clutter once the flow is over.
    expect(screen.queryByRole("list", { name: "Setup progress" })).not.toBeInTheDocument();
  });

  it("offers Ready to get calling and a restart on the end screen, in the same layout", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);
    await confirmMicCheck(device);
    await screen.findByText("Call ended");

    expect(screen.getByText("You're all set — your mic and speakers are working.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ready to get calling?" })).toHaveAttribute(
      "href",
      "/tutorial",
    );
    expect(screen.getByRole("button", { name: "Make another test call" })).toBeEnabled();
  });

  it("auto-ends a call that's been open a minute and offers to try again, without Ready to get calling", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      vi.setSystemTime(start + 60_000);
      act(() => device.volume(0.3));
    } finally {
      vi.useRealTimers();
    }

    expect(
      await screen.findByText('Press "Make another test call" if you still need to test.'),
    ).toBeInTheDocument();
    expect(screen.getByText("Call ended")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make another test call" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Ready to get calling?" })).not.toBeInTheDocument();
  });

  it("lets Make another test call hang up an in-progress mic check and restart from the speaker step", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);
    await user.click(screen.getByRole("button", { name: "Make another test call" }));

    expect(device.disconnected).toBe(true);
    await waitFor(() => expect(device.connectCount).toBe(3));
    expect(device.connectedSessionIds).toEqual([
      "TEST_CALL_SPEAKER",
      "TEST_CALL_MIC",
      "TEST_CALL_SPEAKER",
    ]);
    act(() => device.accept());
    expect(await screen.findByText("Did you hear the test message?")).toBeInTheDocument();
  });

  it("reflects the microphone input level during the mic-check step", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);
    act(() => device.volume(0.6));

    expect(screen.getByRole("meter", { name: "Microphone input level" })).toHaveAttribute(
      "aria-valuenow",
      "0.6",
    );
  });

  it("doesn't crash the displayed level to zero immediately after a brief silence", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0.5));
      vi.setSystemTime(start + 100);
      act(() => device.volume(0));

      const meter = screen.getByRole("meter", { name: "Microphone input level" });
      expect(Number(meter.getAttribute("aria-valuenow"))).toBeGreaterThan(0.25);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rises quickly to reflect a sudden loud spike", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0));
      vi.setSystemTime(start + 100);
      act(() => device.volume(0.9));

      const meter = screen.getByRole("meter", { name: "Microphone input level" });
      expect(Number(meter.getAttribute("aria-valuenow"))).toBeGreaterThan(0.4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("prompts the volunteer to speak up when no input is detected", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    expect(screen.getByText("Can't see bars? Try talking louder.")).toBeInTheDocument();
  });

  it("shows an in-progress prompt for decent volume that hasn't been sustained yet", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);
    act(() => device.volume(0.3));

    expect(screen.getByText("Keep talking until you see a checkmark here.")).toBeInTheDocument();
    expect(screen.queryByText("✓ You're coming through great.")).not.toBeInTheDocument();
  });

  it("confirms and locks in the good hint after ~2 seconds of decent average volume", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0.3));
      const hint = screen.getByText("Keep talking until you see a checkmark here.");
      expect(hint).toBeInTheDocument();
      expect(hint.className).not.toContain("mic-check-hint--confirmed");

      vi.setSystemTime(start + 1000);
      act(() => device.volume(0.3));
      expect(screen.getByText("Keep talking until you see a checkmark here.")).toBeInTheDocument();

      vi.setSystemTime(start + 2100);
      act(() => device.volume(0.3));
      const confirmedHint = screen.getByText("✓ You're coming through great.");
      expect(confirmedHint).toBeInTheDocument();
      expect(confirmedHint.className).toContain("mic-check-hint--confirmed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the confirmed hint sticky even after the volunteer goes quiet again", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0.3));
      vi.setSystemTime(start + 2100);
      act(() => device.volume(0.3));
      expect(screen.getByText("✓ You're coming through great.")).toBeInTheDocument();

      act(() => device.volume(0));
      expect(screen.getByText("✓ You're coming through great.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("still warns about being too loud even after the mic is already confirmed", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);

    vi.useFakeTimers();
    try {
      const start = Date.now();
      act(() => device.volume(0.3));
      vi.setSystemTime(start + 2100);
      act(() => device.volume(0.3));
      expect(screen.getByText("✓ You're coming through great.")).toBeInTheDocument();

      // A real spike takes a beat to register (fast attack, not instant) --
      // advance past that so the smoothed level has caught up to the shout.
      vi.setSystemTime(start + 3100);
      act(() => device.volume(0.95));
      expect(screen.getByText("Too loud — pull back a little.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("warns the volunteer when they are speaking too loud", async () => {
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await reachMicStep(device, user);
    act(() => device.volume(0.95));

    expect(screen.getByText("Too loud — pull back a little.")).toBeInTheDocument();
  });

  it("shows a friendly error and stays idle when microphone access is denied", async () => {
    installMicrophone(vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError")));
    const device = new FakeVoiceDevice();
    const user = userEvent.setup();
    render(<TestCall device={device} />);

    await user.click(screen.getByRole("button", { name: "Make a test call" }));

    expect(
      await screen.findByText("Microphone access is required to make a test call."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Make a test call" })).toBeEnabled();
    expect(device.connectInput).toBeNull();
  });
});
