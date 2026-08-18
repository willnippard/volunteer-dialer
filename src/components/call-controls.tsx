interface CallControlsProps {
  muted: boolean;
  voicemailPending: boolean;
  voicemailEnabled: boolean;
  onMute: () => void;
  onVoicemail: () => void;
  onHangUp: () => void;
}

export function CallControls({
  muted,
  voicemailPending,
  voicemailEnabled,
  onMute,
  onVoicemail,
  onHangUp,
}: CallControlsProps) {
  return (
    <div className="call-controls" aria-label="Call controls">
      <button className="button button--quiet" type="button" onClick={onMute}>
        {muted ? "Unmute" : "Mute"}
      </button>
      <button
        className="button button--voicemail"
        type="button"
        disabled={!voicemailEnabled || voicemailPending}
        onClick={onVoicemail}
      >
        {voicemailPending ? "Starting voicemail" : "Leave voicemail"}
      </button>
      <button className="button button--danger" type="button" onClick={onHangUp}>
        Hang up
      </button>
    </div>
  );
}
