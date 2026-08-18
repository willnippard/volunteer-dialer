import twilio from "twilio";

const { VoiceResponse } = twilio.twiml;

export function browserConferenceTwiml(conferenceName: string): string {
  const response = new VoiceResponse();
  const dial = response.dial();
  dial.conference(
    {
      beep: "false",
      endConferenceOnExit: true,
      participantLabel: "volunteer",
      startConferenceOnEnter: true,
      waitUrl: "",
    },
    conferenceName,
  );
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
