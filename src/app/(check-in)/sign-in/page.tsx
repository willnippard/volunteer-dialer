import { Door } from "@/components/check-in/door";
import { DoorSignIn } from "@/components/check-in/door-sign-in";
import { getSession } from "@/lib/auth/session";
import { getEventLinks } from "@/lib/config";

// The check-in screen and its password gate share one URL: door staff open
// /sign-in once and never navigate again, which is the whole point at an
// entrance. A missing auth secret shouldn't hard-fail the page -- fall back to
// the password form, which will report the real problem on submit.
export default async function CheckInPage() {
  const session = await getSession().catch(() => null);
  const links = getEventLinks();

  if (session?.role === "event") {
    return <Door staffName={session.name} links={links} />;
  }

  return <DoorSignIn links={links} />;
}
