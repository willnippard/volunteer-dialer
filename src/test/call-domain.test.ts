import { describe, expect, it } from "vitest";
import { canTransition, isCallActive, type CallStatus } from "@/phonebank/lib/calls/domain";

describe("call state transitions", () => {
  it.each<[CallStatus, CallStatus]>([
    ["preparing", "connecting"],
    ["connecting", "ringing"],
    ["ringing", "active"],
    ["active", "voicemail_requested"],
    ["voicemail_requested", "voicemail_playing"],
    ["voicemail_playing", "completed"],
  ])("allows %s → %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it.each<CallStatus>(["completed", "busy", "no_answer", "failed", "canceled"])(
    "does not let terminal status %s return to active",
    (status) => {
      expect(canTransition(status, "active")).toBe(false);
      expect(isCallActive(status)).toBe(false);
    },
  );

  it.each<CallStatus>(["preparing", "connecting", "ringing", "voicemail_playing"])(
    "does not allow voicemail to be requested from %s",
    (status) => {
      expect(canTransition(status, "voicemail_requested")).toBe(false);
    },
  );

  it.each<CallStatus>([
    "preparing",
    "connecting",
    "ringing",
    "active",
    "voicemail_requested",
  ])("treats %s as occupying a call slot", (status) => {
    expect(isCallActive(status)).toBe(true);
  });

  it("releases the volunteer's call slot after voicemail handoff", () => {
    expect(isCallActive("voicemail_playing")).toBe(false);
  });
});
