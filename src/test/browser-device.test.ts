import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "events";

// Firefox is the only browser that reaches the output-selection path (it is the
// only one implementing `selectAudioOutput`), and Twilio's AudioHelper enumerates
// devices asynchronously from its own constructor. These fakes reproduce that
// timing: `availableOutputDevices` is empty until enumeration settles, and
// `speakerDevices.set` reads the map synchronously, exactly as the SDK does.
const speakerId = "2pZGCKGbeb1YbDoT35mO/RMSF5OUUPaUV+R7xh4Roiw=";

class FakeOutputDeviceCollection {
  active: string[] = [];
  constructor(private readonly available: Map<string, MediaDeviceInfo>) {}

  async set(deviceId: string) {
    if (!this.available.has(deviceId)) {
      throw new Error(`Devices not found: ${deviceId}`);
    }
    this.active = [deviceId];
  }
}

class FakeAudioHelper extends EventEmitter {
  isOutputSelectionSupported = true;
  availableOutputDevices = new Map<string, MediaDeviceInfo>();
  speakerDevices = new FakeOutputDeviceCollection(this.availableOutputDevices);

  constructor(private readonly enumerationDelayMs: number, private readonly devices: string[]) {
    super();
    void this.enumerate();
  }

  private async enumerate() {
    await new Promise((resolve) => setTimeout(resolve, this.enumerationDelayMs));
    for (const id of this.devices) {
      this.availableOutputDevices.set(id, { deviceId: id } as MediaDeviceInfo);
    }
    this.emit("deviceChange", []);
  }
}

const fakeCall = { on: vi.fn(), disconnect: vi.fn(), mute: vi.fn() };
let audioHelper: FakeAudioHelper;
let enumerationDelayMs = 5;
let enumeratedDevices: string[] = [speakerId];
let deviceConstructions = 0;
let deviceSupported = true;
// The SDK builds this in the Device constructor and never resumes it -- see
// `Device._getOrCreateAudioContext` at device.ts:507 and the absence of any
// `.resume()` call anywhere in the package.
let audioContext: { state: AudioContextState; resume: ReturnType<typeof vi.fn> };
const updateTokenSpy = vi.fn();

vi.mock("@twilio/voice-sdk", () => ({
  Device: class {
    static get isSupported() {
      return deviceSupported;
    }
    static get audioContext() {
      return audioContext;
    }
    audio: FakeAudioHelper;
    constructor() {
      deviceConstructions += 1;
      audioHelper = new FakeAudioHelper(enumerationDelayMs, enumeratedDevices);
      this.audio = audioHelper;
    }
    on() {}
    async connect() {
      return fakeCall;
    }
    updateToken(token: string) {
      updateTokenSpy(token);
    }
    destroy() {}
  },
}));

const { TwilioVoiceDeviceAdapter } = await import("@/lib/twilio/browser-device");

function connectInput(outputDeviceId?: string) {
  return {
    token: "token",
    callSessionId: "session",
    outputDeviceId,
    handlers: {
      onAccepted: vi.fn(),
      onDisconnected: vi.fn(),
      onError: vi.fn(),
      onReconnecting: vi.fn(),
      onReconnected: vi.fn(),
      onTokenWillExpire: vi.fn(),
    },
  };
}

beforeEach(() => {
  deviceConstructions = 0;
  deviceSupported = true;
  // The real `AudioContext.resume()` returns a promise; the adapter chains a
  // `.catch` onto it, so the fake has to as well.
  audioContext = { state: "suspended", resume: vi.fn().mockResolvedValue(undefined) };
  updateTokenSpy.mockClear();
});

describe("TwilioVoiceDeviceAdapter output device selection", () => {
  beforeEach(() => {
    enumerationDelayMs = 5;
    enumeratedDevices = [speakerId];
  });

  it("waits for device enumeration instead of failing with 'Devices not found'", async () => {
    const adapter = new TwilioVoiceDeviceAdapter();
    await adapter.connect(connectInput(speakerId));
    expect(audioHelper.speakerDevices.active).toEqual([speakerId]);
  });

  it("still places the call when the chosen speaker is gone", async () => {
    enumeratedDevices = [];
    vi.useFakeTimers();
    try {
      const adapter = new TwilioVoiceDeviceAdapter();
      const connected = adapter.connect(connectInput(speakerId));
      // The device never turns up, so the wait has to give up on its own timer.
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(connected).resolves.toBeUndefined();
      expect(audioHelper.speakerDevices.active).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips output selection when no device was chosen", async () => {
    const adapter = new TwilioVoiceDeviceAdapter();
    await adapter.connect(connectInput(undefined));
    expect(audioHelper.speakerDevices.active).toEqual([]);
  });
});

describe("TwilioVoiceDeviceAdapter gesture preparation", () => {
  it("builds the Twilio device synchronously, so it lands inside the user gesture", () => {
    const adapter = new TwilioVoiceDeviceAdapter();

    // No await: iOS Safari only treats the device (and the AudioContext its
    // constructor creates) as user-initiated if it is built on the same tick
    // as the tap, before `getUserMedia` and the `/api/calls` round trip.
    adapter.prepare();

    expect(deviceConstructions).toBe(1);
  });

  it("resumes the shared AudioContext, which the SDK creates suspended and never resumes", () => {
    const adapter = new TwilioVoiceDeviceAdapter();

    adapter.prepare();

    expect(audioContext.resume).toHaveBeenCalled();
  });

  it("reuses the prepared device rather than rebuilding it outside the gesture", async () => {
    const adapter = new TwilioVoiceDeviceAdapter();

    adapter.prepare();
    await adapter.connect(connectInput());

    expect(deviceConstructions).toBe(1);
    expect(updateTokenSpy).toHaveBeenCalledWith("token");
  });

  it("still builds a device when connect is called without prepare", async () => {
    const adapter = new TwilioVoiceDeviceAdapter();

    await adapter.connect(connectInput());

    expect(deviceConstructions).toBe(1);
  });

  it("reports whether the browser can place calls at all", () => {
    const adapter = new TwilioVoiceDeviceAdapter();
    expect(adapter.isSupported()).toBe(true);

    deviceSupported = false;
    expect(adapter.isSupported()).toBe(false);
  });
});
