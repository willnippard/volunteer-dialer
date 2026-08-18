import { describe, expect, it } from "vitest";
import {
  browserConferenceTwiml,
  incomingTwiml,
  recipientConferenceTwiml,
  voicemailTwiml,
} from "@/lib/twilio/twiml";

function xmlDocument(xml: string) {
  return new DOMParser().parseFromString(xml, "text/xml");
}

describe("Twilio voice instructions", () => {
  it("makes the volunteer end the conference when the browser leaves", () => {
    const document = xmlDocument(browserConferenceTwiml("call_private"));
    const conference = document.querySelector("Conference");

    expect(conference?.textContent).toBe("call_private");
    expect(conference?.getAttribute("endConferenceOnExit")).toBe("true");
    expect(conference?.getAttribute("beep")).toBe("false");
    expect(document.querySelector("Record")).toBeNull();
  });

  it("keeps the recipient leg independent when it leaves the conference", () => {
    const document = xmlDocument(recipientConferenceTwiml("call_private"));
    const conference = document.querySelector("Conference");

    expect(conference?.textContent).toBe("call_private");
    expect(conference?.getAttribute("endConferenceOnExit")).toBe("false");
    expect(document.querySelector("Record")).toBeNull();
  });

  it("plays one recording before reporting completion", () => {
    const document = xmlDocument(
      voicemailTwiml(
        "https://storage.example.ca/object.mp3?token=signed",
        "https://dial.example.ca/api/twilio/voicemail-complete?session=abc",
      ),
    );

    expect(document.querySelectorAll("Play")).toHaveLength(1);
    expect(document.querySelector("Play")?.textContent).toBe(
      "https://storage.example.ca/object.mp3?token=signed",
    );
    expect(document.querySelector("Redirect")?.getAttribute("method")).toBe("POST");
    expect(document.querySelector("Redirect")?.textContent).toContain("voicemail-complete");
    expect(document.querySelector("Record")).toBeNull();
  });

  it("announces that incoming calls are not monitored and hangs up", () => {
    const document = xmlDocument(incomingTwiml());

    expect(document.querySelector("Say")?.textContent).toContain("not monitored");
    expect(document.querySelector("Hangup")).not.toBeNull();
    expect(document.querySelector("Record")).toBeNull();
  });
});
