// Signing out mid-call tears down the Twilio device and abandons a contact
// that claim_next_campaign_contact has already marked contacted, so the dialer needs to
// disable the sign-out button while a call is in flight. The button lives in
// the global nav now -- outside the dialer's React tree -- so the dialer
// publishes the lock through this module-level store instead of a prop.
type Listener = () => void;

let locked = false;
const listeners = new Set<Listener>();

export function setSignOutLocked(next: boolean) {
  if (next === locked) return;
  locked = next;
  for (const listener of listeners) listener();
}

export function subscribeSignOutLock(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isSignOutLocked() {
  return locked;
}

// The server renders every page before any call exists, so the lock is always
// off there. useSyncExternalStore needs a stable reference for this.
export function isSignOutLockedOnServer() {
  return false;
}
