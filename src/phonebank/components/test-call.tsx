"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CallStatusRail } from "@/phonebank/components/call-status";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import {
  createVoiceDeviceAdapter,
  type VoiceDeviceAdapter,
} from "@/lib/twilio/browser-device";
import { TEST_CALL_MIC_SESSION_ID, TEST_CALL_SPEAKER_SESSION_ID } from "@/lib/twilio/test-call";

// "speaker" confirms they can hear the test message; "mic" confirms they
// can be heard. Kept as two distinct steps rather than testing both at
// once, which made it unclear which half (if either) was actually working.
type TestCallPhase = "idle" | "connecting" | "speaker" | "mic" | "ended";

// Chunked like a classic VU meter: the first 5 segments mark the normal
// talking range, the next 2 mean "getting loud", and the last is clipping.
const MIC_CHECK_SEGMENTS = 8;
const MIC_CHECK_LOUD_SEGMENT = 5;
const MIC_CHECK_HOT_SEGMENT = 7;

// The "you sound great" hint only fires once the volunteer has held a
// decent average level for a couple of seconds -- reacting to a single
// loud syllable felt flashy and premature. Once confirmed, it stays
// confirmed for the rest of the call rather than flickering during
// normal pauses.
const MIC_CHECK_CONFIRM_SEGMENTS = 2;
const MIC_CHECK_CONFIRM_WINDOW_MS = 2000;

// Once confirmed, the call finishes on its own -- no button to click. This
// delay just gives the volunteer a moment to actually see the confirmation
// before the call wraps up underneath it.
const MIC_CHECK_AUTO_FINISH_DELAY_MS = 1500;

// The displayed level is smoothed like a VU meter rather than showing the
// raw instantaneous sample, which flickered to zero in every gap between
// words. Rising quickly (short attack) still lets a loud moment register
// almost immediately; falling slowly (longer release) means a brief pause
// doesn't crash the bar -- it reflects the recent average, not the instant.
const MIC_CHECK_ATTACK_SECONDS = 0.08;
const MIC_CHECK_RELEASE_SECONDS = 0.5;

// Neither the speaker-test nor the mic-check call should be left open
// indefinitely if the volunteer wanders off or gets stuck -- each call
// auto-ends a minute after it connects.
const TEST_CALL_TIMEOUT_MS = 60_000;

function litMicCheckSegments(inputVolume: number): number {
  return Math.max(0, Math.min(MIC_CHECK_SEGMENTS, Math.round(inputVolume * MIC_CHECK_SEGMENTS)));
}

function micCheckZone(segmentIndex: number): "good" | "loud" | "hot" {
  if (segmentIndex >= MIC_CHECK_HOT_SEGMENT) return "hot";
  if (segmentIndex >= MIC_CHECK_LOUD_SEGMENT) return "loud";
  return "good";
}

async function readToken(response: Response) {
  return (await response.json().catch(() => ({}))) as { token?: string; error?: string };
}

// Reported to the parent so it can show this as the page's own headline
// instead of duplicating it inside the widget -- one clear title at a
// time telling the volunteer exactly where they are, not two.
function currentStepTitle(
  phase: TestCallPhase,
  endReason: "success" | "timeout",
  dictionary: Dictionary,
): string | null {
  if (phase === "speaker") return dictionary.testCall.step1Title;
  if (phase === "mic") return dictionary.testCall.step2Title;
  if (phase === "ended") return endReason === "timeout" ? dictionary.testCall.autoEndedTitle : dictionary.testCall.completeTitle;
  return null;
}

function micCheckHint(litSegments: number, confirmed: boolean, dictionary: Dictionary): string {
  if (litSegments >= MIC_CHECK_SEGMENTS) return dictionary.testCall.hints.tooLoud;
  if (confirmed) return dictionary.testCall.hints.confirmed;
  if (litSegments === 0) return dictionary.testCall.hints.cantSeeBars;
  return dictionary.testCall.hints.keepTalking;
}

interface TestCallProps {
  device?: VoiceDeviceAdapter;
  // Skips the idle "Make a test call" screen and connects the speaker-test
  // call the moment the widget mounts -- for entry points (the welcome
  // page's "Test your setup", the tutorial's "Return") where landing here
  // already *is* the request to start testing, so making the volunteer
  // click a second, identical-looking button is just a repeated step.
  autoStart?: boolean;
  // Lets a parent (e.g. the landing page) react to whether the widget is
  // mid-flow, so it can free up space by hiding unrelated actions.
  onActiveChange?: (active: boolean) => void;
  // Lets a parent show the current step as its own page headline. Fires
  // null while idle/connecting, when the parent should show its own
  // default title instead.
  onTitleChange?: (title: string | null) => void;
  dictionary?: Dictionary;
}

export function TestCall({
  device,
  autoStart,
  onActiveChange,
  onTitleChange,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: TestCallProps) {
  const strings = dictionary.testCall;
  const [voiceDevice] = useState<VoiceDeviceAdapter>(() => device || createVoiceDeviceAdapter());
  const [phase, setPhase] = useState<TestCallPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [inputVolume, setInputVolume] = useState(0);
  const [micConfirmed, setMicConfirmed] = useState(false);
  const [endReason, setEndReason] = useState<"success" | "timeout">("success");
  const autoStartedRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);
  const micConfirmedRef = useRef(false);
  const smoothedVolumeRef = useRef(0);
  const lastVolumeSampleAtRef = useRef<number | null>(null);
  const aboveConfirmThresholdSinceRef = useRef<number | null>(null);
  const confirmedAtRef = useRef<number | null>(null);
  const autoFinishedRef = useRef(false);
  const timedOutRef = useRef(false);
  // Set right before disconnecting for a "didn't hear it" replay, so the
  // disconnect handler knows to immediately reconnect instead of ending.
  const retryingRef = useRef(false);
  // Set right before hanging up the speaker-test call after confirming it
  // was heard, so the disconnect handler starts the separate mic-check call
  // instead of ending the whole flow there.
  const advancingToMicRef = useRef(false);
  // Set right before hanging up an in-progress call because the volunteer
  // clicked "Make another test call" mid-flow, so the disconnect handler
  // restarts from the speaker step instead of landing on "ended".
  const restartingRef = useRef(false);

  useEffect(() => () => voiceDevice.destroy(), [voiceDevice]);

  // The ref (not just checking `phase`) guards against React's dev-mode
  // double-invoke of effects, which would otherwise fire two overlapping
  // speaker-test calls before the first one's state update ever lands. That
  // same ref also means it's safe to run this on every re-render instead of
  // memoizing startTestCall just to satisfy the dependency list.
  useEffect(() => {
    if (!autoStart || autoStartedRef.current) return;
    autoStartedRef.current = true;
    startTestCall();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  useEffect(() => {
    // "ended" still has its own "Ready to get calling?" below, so the
    // landing page's separate copy of that link stays hidden for it too --
    // only the untouched idle state needs the page's own version.
    onActiveChange?.(phase !== "idle");
  }, [phase, onActiveChange]);

  useEffect(() => {
    onTitleChange?.(currentStepTitle(phase, endReason, dictionary));
  }, [phase, endReason, onTitleChange, dictionary]);

  useEffect(() => {
    if (phase !== "speaker" && phase !== "mic") return;
    const tick = () => {
      if (startedAtRef.current) {
        setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)));
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  function resetMicCheck() {
    setInputVolume(0);
    setMicConfirmed(false);
    micConfirmedRef.current = false;
    smoothedVolumeRef.current = 0;
    lastVolumeSampleAtRef.current = null;
    aboveConfirmThresholdSinceRef.current = null;
    confirmedAtRef.current = null;
    autoFinishedRef.current = false;
    timedOutRef.current = false;
  }

  function handleVolume(rawVolume: number) {
    const now = Date.now();
    if (lastVolumeSampleAtRef.current === null) {
      // Nothing to smooth from yet -- start exactly where the mic is.
      smoothedVolumeRef.current = rawVolume;
    } else {
      const dtSeconds = Math.max(0, (now - lastVolumeSampleAtRef.current) / 1000);
      const rising = rawVolume > smoothedVolumeRef.current;
      const timeConstant = rising ? MIC_CHECK_ATTACK_SECONDS : MIC_CHECK_RELEASE_SECONDS;
      const alpha = 1 - Math.exp(-dtSeconds / timeConstant);
      smoothedVolumeRef.current += (rawVolume - smoothedVolumeRef.current) * alpha;
    }
    lastVolumeSampleAtRef.current = now;
    setInputVolume(smoothedVolumeRef.current);

    // Checked on the volume events themselves (same reasoning as the
    // auto-finish below): a plain setTimeout would get throttled if the
    // tab is backgrounded, but Twilio keeps delivering these regardless.
    if (
      !timedOutRef.current &&
      startedAtRef.current !== null &&
      now - startedAtRef.current >= TEST_CALL_TIMEOUT_MS
    ) {
      timedOutRef.current = true;
      voiceDevice.disconnect();
      return;
    }

    if (micConfirmedRef.current) {
      // Driven off the volume events themselves rather than a setTimeout --
      // background tabs get their JS timers throttled by the browser (can
      // stall for minutes), but Twilio keeps delivering volume samples
      // regardless of tab focus, so this keeps firing on real wall-clock
      // time even while the tab is backgrounded.
      if (
        !autoFinishedRef.current &&
        confirmedAtRef.current !== null &&
        now - confirmedAtRef.current >= MIC_CHECK_AUTO_FINISH_DELAY_MS
      ) {
        autoFinishedRef.current = true;
        voiceDevice.disconnect();
      }
      return;
    }
    const segments = litMicCheckSegments(smoothedVolumeRef.current);
    if (segments < MIC_CHECK_CONFIRM_SEGMENTS) {
      aboveConfirmThresholdSinceRef.current = null;
      return;
    }
    if (aboveConfirmThresholdSinceRef.current === null) {
      aboveConfirmThresholdSinceRef.current = now;
    } else if (now - aboveConfirmThresholdSinceRef.current >= MIC_CHECK_CONFIRM_WINDOW_MS) {
      micConfirmedRef.current = true;
      confirmedAtRef.current = now;
      setMicConfirmed(true);
    }
  }

  async function connectTestCall(callSessionId: string, phaseOnAccept: "speaker" | "mic") {
    setError(null);
    setPhase("connecting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());

      const response = await fetch("/api/twilio/test-call-token", { method: "POST" });
      const result = await readToken(response);
      if (!response.ok || !result.token) {
        throw new Error(result.error || strings.errors.couldNotStart);
      }

      await voiceDevice.connect({
        token: result.token,
        callSessionId,
        handlers: {
          onAccepted: () => {
            startedAtRef.current = Date.now();
            setPhase(phaseOnAccept);
          },
          onDisconnected: () => {
            startedAtRef.current = null;
            const wasTimedOut = timedOutRef.current;
            resetMicCheck();
            if (retryingRef.current) {
              retryingRef.current = false;
              setElapsedSeconds(0);
              void connectTestCall(TEST_CALL_SPEAKER_SESSION_ID, "speaker");
              return;
            }
            if (advancingToMicRef.current) {
              advancingToMicRef.current = false;
              setElapsedSeconds(0);
              void connectTestCall(TEST_CALL_MIC_SESSION_ID, "mic");
              return;
            }
            if (restartingRef.current) {
              restartingRef.current = false;
              setElapsedSeconds(0);
              void connectTestCall(TEST_CALL_SPEAKER_SESSION_ID, "speaker");
              return;
            }
            // Otherwise this really is the end -- leave the clock showing
            // how long that last call ran instead of snapping to 00:00.
            setEndReason(wasTimedOut ? "timeout" : "success");
            setPhase("ended");
          },
          onError: (message) => setError(message || strings.errors.interrupted),
          onReconnecting: () => setError(dictionary.common.reconnecting),
          onReconnected: () => setError(null),
          onTokenWillExpire: () => {},
          onVolume: handleVolume,
        },
      });
    } catch (caught) {
      setError(
        caught instanceof DOMException && caught.name === "NotAllowedError"
          ? strings.errors.micRequired
          : caught instanceof Error
            ? caught.message
            : strings.errors.couldNotStart,
      );
      setPhase("idle");
    }
  }

  function startTestCall() {
    if (phase === "connecting" || phase === "speaker" || phase === "mic") return;
    void connectTestCall(TEST_CALL_SPEAKER_SESSION_ID, "speaker");
  }

  function confirmHeardSpeaker() {
    // Ends the speaker-test call outright rather than reusing it for the
    // mic check -- listening and talking are opposite tasks, and doing both
    // in the same call blurred which one was actually being tested.
    advancingToMicRef.current = true;
    voiceDevice.disconnect();
  }

  function retrySpeakerTest() {
    retryingRef.current = true;
    voiceDevice.disconnect();
  }

  function restartTestCall() {
    // "Make another test call" is offered from the mic-check step onward,
    // as an early exit for anyone who wants to bail before it finishes --
    // hang up whatever's active first, then the disconnect handler restarts.
    if (phase === "connecting" || phase === "speaker" || phase === "mic") {
      restartingRef.current = true;
      voiceDevice.disconnect();
      return;
    }
    startTestCall();
  }

  // Drives the progress stepper below -- the speaker call and the mic-check
  // call are two distinct Twilio calls, but from the volunteer's side
  // they're just step 1 and step 2 of one setup flow.
  const setupStep = phase === "mic" ? 2 : 1;

  return (
    <div className="test-call">
      {error ? (
        <p className="call-error" role="alert">
          {error}
        </p>
      ) : null}

      {phase === "idle" ? (
        <button
          className="button button--primary button--call button--soft"
          type="button"
          onClick={startTestCall}
        >
          {strings.makeTestCallButton}
        </button>
      ) : null}

      {phase === "connecting" || phase === "speaker" || phase === "mic" || phase === "ended" ? (
        <div className="test-call-active">
          {phase !== "ended" ? (
            <ol className="test-call-progress" aria-label={strings.setupProgressAriaLabel}>
              <li
                className={
                  setupStep > 1
                    ? "test-call-progress-step test-call-progress-step--done"
                    : "test-call-progress-step test-call-progress-step--active"
                }
              >
                <span className="test-call-progress-index" aria-hidden="true">
                  {setupStep > 1 ? "✓" : "1"}
                </span>
                {strings.progressSpeakers}
              </li>
              <li
                className={
                  setupStep === 2
                    ? "test-call-progress-step test-call-progress-step--active"
                    : "test-call-progress-step"
                }
              >
                <span className="test-call-progress-index" aria-hidden="true">
                  2
                </span>
                {strings.progressMicCheck}
              </li>
            </ol>
          ) : null}
          <div className="test-call-status-row">
            <CallStatusRail
              status={phase === "connecting" ? "connecting" : phase === "ended" ? "ended" : "active"}
              elapsedSeconds={elapsedSeconds}
              note=""
              dictionary={dictionary}
            />
            <div className="test-call-step">
              {phase === "speaker" ? (
                <p className="test-call-step-prompt">{strings.didYouHearPrompt}</p>
              ) : phase === "mic" ? (
                <>
                  <p className="test-call-step-prompt">{strings.sayAFewWordsPrompt}</p>
                  <div
                    className="mic-check-bars"
                    role="meter"
                    aria-label={strings.micLevelAriaLabel}
                    aria-valuemin={0}
                    aria-valuemax={1}
                    aria-valuenow={inputVolume}
                  >
                    {Array.from({ length: MIC_CHECK_SEGMENTS }, (_, index) => (
                      <span
                        key={index}
                        aria-hidden="true"
                        className={
                          index < litMicCheckSegments(inputVolume)
                            ? `mic-check-bar mic-check-bar--${micCheckZone(index)} mic-check-bar--lit`
                            : "mic-check-bar"
                        }
                      />
                    ))}
                  </div>
                  <p className={micConfirmed ? "mic-check-hint mic-check-hint--confirmed" : "mic-check-hint"}>
                    {micCheckHint(litMicCheckSegments(inputVolume), micConfirmed, dictionary)}
                  </p>
                </>
              ) : phase === "ended" && endReason === "timeout" ? (
                <p className="test-call-step-prompt">
                  {strings.autoEndedPrompt.replace("{button}", strings.makeAnotherTestCall)}
                </p>
              ) : phase === "ended" ? (
                <p className="test-call-step-prompt">{strings.allSetPrompt}</p>
              ) : null}
            </div>
          </div>

          <div className="step-nav">
            <div className="step-nav-back">
              {phase === "speaker" ? (
                <button className="button button--outline button--call" type="button" onClick={retrySpeakerTest}>
                  {strings.didntHearTryAgain}
                </button>
              ) : phase === "mic" || phase === "ended" ? (
                <button className="button button--outline button--call" type="button" onClick={restartTestCall}>
                  {strings.makeAnotherTestCall}
                </button>
              ) : null}
            </div>
            {phase === "speaker" ? (
              <button className="step-nav-skip" type="button" onClick={confirmHeardSpeaker}>
                {strings.skip}
              </button>
            ) : (
              <span className="step-nav-skip" aria-hidden="true" />
            )}
            <div className="step-nav-forward">
              {phase === "speaker" ? (
                <button
                  className="button button--primary button--call"
                  type="button"
                  onClick={confirmHeardSpeaker}
                >
                  {strings.yesIHeardIt}
                </button>
              ) : phase === "mic" || (phase === "ended" && endReason === "success") ? (
                <Link className="button button--primary button--call button--hero" href="/tutorial">
                  {dictionary.common.readyToGetCalling}
                </Link>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
