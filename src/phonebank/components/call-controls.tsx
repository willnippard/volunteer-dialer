import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

interface CallControlsProps {
  muted: boolean;
  voicemailPending: boolean;
  voicemailEnabled: boolean;
  onMute: () => void;
  onVoicemail: () => void;
  onHangUp: () => void;
  dictionary?: Dictionary;
}

export function CallControls({
  muted,
  voicemailPending,
  voicemailEnabled,
  onMute,
  onVoicemail,
  onHangUp,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: CallControlsProps) {
  const strings = dictionary.callControls;
  return (
    <div className="call-controls" aria-label={strings.ariaLabel}>
      <button className="button button--quiet" type="button" onClick={onMute}>
        {muted ? strings.unmute : strings.mute}
      </button>
      <button
        className="button button--voicemail"
        type="button"
        disabled={!voicemailEnabled || voicemailPending}
        onClick={onVoicemail}
      >
        {voicemailPending ? strings.startingVoicemail : strings.leaveVoicemail}
      </button>
      <button className="button button--danger" type="button" onClick={onHangUp}>
        {strings.hangUp}
      </button>
    </div>
  );
}
