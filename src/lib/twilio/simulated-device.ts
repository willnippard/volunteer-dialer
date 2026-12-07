import type { BrowserCallHandlers, VoiceDeviceAdapter, VoiceDeviceConnectInput } from "@/lib/twilio/browser-device";

// How long the pretend browser leg takes to "connect".
const CONNECT_MS = 700;

// Stands in for the Twilio device in a campaign with simulated calls. It
// raises the same events at the same points -- connected, then disconnected
// when hung up -- so the dialer runs exactly as it does for a real call,
// without a microphone, Twilio, or a phone line.
export class SimulatedVoiceDevice implements VoiceDeviceAdapter {
  private handlers: BrowserCallHandlers | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  isSupported(): boolean {
    return true;
  }

  prepare(): void {}

  async connect(input: VoiceDeviceConnectInput): Promise<void> {
    this.handlers = input.handlers;
    this.later(() => this.handlers?.onAccepted(), CONNECT_MS);
  }

  // Like the real device, hanging up is reported back as a disconnect event.
  disconnect(): void {
    const handlers = this.handlers;
    this.handlers = null;
    if (handlers) this.later(() => handlers.onDisconnected(), 0);
  }

  setMuted(): void {}

  updateToken(): void {}

  destroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.handlers = null;
  }

  private later(callback: () => void, ms: number) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    this.timers.add(timer);
  }
}
