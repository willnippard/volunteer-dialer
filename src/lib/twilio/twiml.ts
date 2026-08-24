import twilio from "twilio";

const { VoiceResponse } = twilio.twiml;

export function browserConferenceTwiml(conferenceName: string, waitUrl: string): string {
  const response = new VoiceResponse();
  const dial = response.dial();
  dial.conference(
    {
      beep: "false",
      endConferenceOnExit: true,
      participantLabel: "volunteer",
      startConferenceOnEnter: true,
      // Waits alone in the conference while the recipient's leg is dialing
      // and ringing (that leg only joins once it's answered). Left empty,
      // the volunteer hears nothing at all here and the call feels like it
      // "connects suddenly" -- point this at a ringback tone instead so it
      // sounds like a normal outbound call.
      waitUrl,
    },
    conferenceName,
  );
  return response.toString();
}

export function ringbackTwiml(audioUrl: string): string {
  const response = new VoiceResponse();
  response.play({ loop: 0 }, audioUrl);
  return response.toString();
}

export function recipientConferenceTwiml(conferenceName: string): string {
  const response = new VoiceResponse();
  const dial = response.dial();
  dial.conference(
    {
      beep: "false",
      endConferenceOnExit: false,
      participantLabel: "recipient",
      startConferenceOnEnter: true,
      waitUrl: "",
    },
    conferenceName,
  );
  return response.toString();
}

export function voicemailTwiml(mediaUrl: string, completionUrl: string): string {
  const response = new VoiceResponse();
  response.play(mediaUrl);
  response.redirect({ method: "POST" }, completionUrl);
  return response.toString();
}

export function hangupTwiml(): string {
  const response = new VoiceResponse();
  response.hangup();
  return response.toString();
}

// The volunteer's own Skip/Next hangs each of these up client-side once
// they're done with that step -- Twilio must never end the call out from
// under them on a fixed timer. An hour is just a safety ceiling in case the
// browser tab is abandoned outright.
const TEST_CALL_HOLD_SECONDS = 3600;

export function testCallSpeakerTwiml(): string {
  const response = new VoiceResponse();
  response.say("Can you hear me? This is what a call sounds like.");
  response.pause({ length: TEST_CALL_HOLD_SECONDS });
  return response.toString();
}

export function testCallMicTwiml(): string {
  const response = new VoiceResponse();
  response.say("Now say something out loud so we can check your microphone.");
  response.pause({ length: TEST_CALL_HOLD_SECONDS });
  return response.toString();
}
