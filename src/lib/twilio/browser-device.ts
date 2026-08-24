"use client";

import { Device, type Call } from "@twilio/voice-sdk";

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
  connect(input: VoiceDeviceConnectInput): Promise<void>;
  disconnect(): void;
  setMuted(muted: boolean): void;
  updateToken(token: string): void;
  destroy(): void;
}

export class TwilioVoiceDeviceAdapter implements VoiceDeviceAdapter {
  private device: Device | null = null;
  private call: Call | null = null;

  async connect(input: VoiceDeviceConnectInput): Promise<void> {
    this.destroy();
    const device = new Device(input.token, {
      closeProtection: false,
      tokenRefreshMs: 60_000,
    });
    this.device = device;
    device.on("error", (error) => input.handlers.onError(error.message));
    device.on("tokenWillExpire", input.handlers.onTokenWillExpire);

    const audio = device.audio;
    if (input.outputDeviceId && audio?.isOutputSelectionSupported) {
      await audio.speakerDevices.set(input.outputDeviceId);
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
  }
}

export function createVoiceDeviceAdapter(): VoiceDeviceAdapter {
  return new TwilioVoiceDeviceAdapter();
}
