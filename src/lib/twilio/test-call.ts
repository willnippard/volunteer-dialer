// Sentinel CallSessionIds used by the "Make a test call" flow. Neither ever
// corresponds to a real call_audit row -- the browser voice webhook checks
// for them and short-circuits straight to test TwiML, skipping the database
// entirely. Real sessions are UUIDs, so these can never collide with one.
//
// Two separate calls rather than one call with two UI steps: the speaker
// test and the mic check ask the volunteer to do opposite things (listen,
// then talk), and running them back-to-back in the same call made it
// unclear when to switch from one to the other.
export const TEST_CALL_SPEAKER_SESSION_ID = "TEST_CALL_SPEAKER";
export const TEST_CALL_MIC_SESSION_ID = "TEST_CALL_MIC";
