**This is the test campaign. It writes to Qomon for real.**

That is the whole point of it. The demo campaign deliberately keeps everything local, which means it cannot tell you whether the Qomon side still works — and the Qomon side is exactly what broke silently for four days in September. Anything you log here goes to the real CRM, against one throwaway contact made for the purpose.

So: use this when you want to prove the full path works end to end. Use **Demo Campaign** when you just want to show somebody the dialer.

The contact is a Qomon record called "Dialer Test". Its number reaches a member of our own team who has agreed to be called, so you will get a real answer. The contact is never used up — call it as many times as you need.

---

Hi, my name is {your name}, I'm calling on behalf of Mike Morrice.

Am I speaking with {first name}?

*[You are. Say hello properly — someone you work with has picked up the phone.]*

I'm just testing the call desk. Nothing I log here is real campaign data.

*[Have a short conversation, then end the call however you like.]*

---

**What to check after you hang up.**

Log an outcome and submit. Then confirm the whole chain:

1. The outcome saved — you land back on Next Contact with no error. If you get "The call desk could not complete that request", something is wrong server-side; check the Vercel logs for the interactions route.
2. The interaction reached Qomon — open the "Dialer Test" contact in Qomon and look for a new interaction carrying the tag that matches your outcome (contacted, left voicemail, contacted - no response, wrong number, do not call).
3. If you picked a support level, it changed on that Qomon contact too. That is a separate sync from the interaction and it can fail on its own.

If step 1 works and step 2 does not, the failure is in the Qomon sync rather than the dialer, and `qomon_sync_log` will have a row explaining why.
