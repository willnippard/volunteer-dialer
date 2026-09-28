"use client";

import { Device, type Call } from "@twilio/voice-sdk";

type AudioHelper = NonNullable<Device["audio"]>;

const OUTPUT_DEVICE_TIMEOUT_MS = 2_000;

/**
 * Twilio's AudioHelper kicks off `enumerateDevices()` asynchronously from its own
 * constructor, so `availableOutputDevices` is still empty on the tick where we would
 * otherwise select a speaker. `speakerDevices.set` reads that map synchronously and
 * rejects with "Devices not found: <id>". Only Firefox reaches this path at all — it
 * is the sole browser implementing `selectAudioOutput`, which is what gives us an id.
 */
function waitForOutputDevice(audio: AudioHelper, deviceId: string): Promise<void> {
  if (audio.availableOutputDevices.has(deviceId)) return Promise.resolve();
  return new Promise((resolve) => {
    function settle() {
      clearTimeout(timer);
      audio.removeListener("deviceChange", onDeviceChange);
      resolve();
    }
    const onDeviceChange = () => {
      if (audio.availableOutputDevices.has(deviceId)) settle();
    };
    const timer = setTimeout(settle, OUTPUT_DEVICE_TIMEOUT_MS);
    audio.on("deviceChange", onDeviceChange);
  });
}

export interface BrowserCallHandlers {
  onAccepted: () => void;
  onDisconnected: () => void;
  onError: (message: string) => void;
  onReconnecting: () => void;
  onReconnected: () => void;
  onTokenWillExpire: () => void;
  onVolume?: (inputVolume: number) => void;
}

export interface VoiceDeviceConnectInput {
  token: string;
  callSessionId: string;
  outputDeviceId?: string;
  handlers: BrowserCallHandlers;
}

export interface VoiceDeviceAdapter {
  isSupported(): boolean;
  prepare(): void;
  connect(input: VoiceDeviceConnectInput): Promise<void>;
  disconnect(): void;
  setMuted(muted: boolean): void;
  updateToken(token: string): void;
  destroy(): void;
}

const DEVICE_OPTIONS = {
  closeProtection: false,
  tokenRefreshMs: 60_000,
} as const;

/**
 * `new Device(token)` only stores the token (`updateToken` type-checks it and
 * assigns; nothing parses the JWT until the device actually signals), so the
 * device can be built before a real token exists and handed the live one at
 * `connect`.
 */
const UNSET_TOKEN = "";

export class TwilioVoiceDeviceAdapter implements VoiceDeviceAdapter {
  private device: Device | null = null;
  private call: Call | null = null;
  // A device that has already carried a call has its listeners attached, so
  // reusing it would double-fire every handler. Only a freshly prepared device
  // is safe to reuse.
  private deviceIsFresh = false;

  isSupported(): boolean {
    return Device.isSupported;
  }

  /**
   * Builds the device on the same tick as the volunteer's tap, before the
   * `getUserMedia` prompt and the `/api/calls` round trip consume the user
   * gesture. Twilio's own guidance is to construct the Device on a user
   * interaction (see COMMON_ISSUES.md, "Working around the browsers' autoplay
   * policy"); Safari is the strictest enforcer. The constructor is also what
   * creates the SDK's shared AudioContext, which Safari starts `suspended`
   * when it isn't gesture-initiated -- and the SDK never resumes it.
   */
  prepare(): void {
    this.destroy();
    this.device = new Device(UNSET_TOKEN, DEVICE_OPTIONS);
    this.deviceIsFresh = true;
    const context = Device.audioContext;
    if (context?.state === "suspended") {
      // Fire-and-forget: a rejection here only means the gesture was already
      // spent, which is exactly the case the call itself will surface.
      void context.resume().catch(() => undefined);
    }
  }

  async connect(input: VoiceDeviceConnectInput): Promise<void> {
    let device = this.device;
    if (device && this.deviceIsFresh) {
      device.updateToken(input.token);
    } else {
      this.destroy();
      device = new Device(input.token, DEVICE_OPTIONS);
      this.device = device;
    }
    this.deviceIsFresh = false;
    device.on("error", (error) => input.handlers.onError(error.message));
    device.on("tokenWillExpire", input.handlers.onTokenWillExpire);

    const audio = device.audio;
    if (input.outputDeviceId && audio?.isOutputSelectionSupported) {
      await waitForOutputDevice(audio, input.outputDeviceId);
      try {
        await audio.speakerDevices.set(input.outputDeviceId);
      } catch {
        // The chosen speaker went away between the picker and the dial. Twilio falls
        // back to the default output, so this must never abort the call itself.
      }
    }

    const call = await device.connect({
      params: { CallSessionId: input.callSessionId },
      rtcConstraints: { audio: true },
    });
    this.call = call;
    call.on("accept", input.handlers.onAccepted);
    call.on("disconnect", input.handlers.onDisconnected);
    call.on("cancel", input.handlers.onDisconnected);
    call.on("reject", input.handlers.onDisconnected);
    call.on("error", (error) => input.handlers.onError(error.message));
    call.on("reconnecting", input.handlers.onReconnecting);
    call.on("reconnected", input.handlers.onReconnected);
    if (input.handlers.onVolume) {
      call.on("volume", (inputVolume) => input.handlers.onVolume?.(inputVolume));
    }
  }

  disconnect() {
    this.call?.disconnect();
    this.call = null;
  }

  setMuted(muted: boolean) {
    this.call?.mute(muted);
  }

  updateToken(token: string) {
    this.device?.updateToken(token);
  }

  destroy() {
    this.call?.disconnect();
    this.call = null;
    this.device?.destroy();
    this.device = null;
    this.deviceIsFresh = false;
  }
}

export function createVoiceDeviceAdapter(): VoiceDeviceAdapter {
  return new TwilioVoiceDeviceAdapter();
}
