import { NextResponse, type NextRequest } from "next/server";
import { Resend } from "resend";
import { ilikeExact } from "@/lib/action-helpers";
import { copiesEmail, sendDeliveryAlert } from "@/lib/email";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** What went wrong, in the committee's words, by Resend's status of the email. */
const PROBLEMS: Record<string, string> = {
  bounced: "The receiving mail server rejected it.",
  failed: "It could not be sent.",
  suppressed:
    "It was not sent, because an earlier email to this address bounced or was marked as spam.",
  complained:
    "It arrived, but was marked as spam. Later emails to this address may be stopped.",
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Reported = {
  type?: string;
  data?: {
    email_id?: string;
    bounce?: { message?: string };
    failed?: { reason?: string };
    suppressed?: { message?: string };
  };
};

const ignored = () => NextResponse.json({ ignored: true });

/**
 * Called by Resend when an email bounces, fails, is suppressed or is marked
 * as spam. Alerts the club's copies address (clubs.copies_email).
 *
 * The call itself isn't trusted: it only says which email to look at. The
 * email is then read from Resend with our own key, and its status, address
 * and tags come from there, so a made-up call does nothing. That needs a
 * RESEND_API_KEY with full access; a sending-only key can't read emails.
 * Only the reason is taken from the call, once the email is confirmed.
 *
 * Emails without the tags lib/email.ts adds, and the copies and alerts
 * themselves, are ignored. Any other failure answers 5xx, so Resend calls again.
 */
export async function POST(request: NextRequest) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Not configured" }, { status: 503 });

  const call = (await request.json().catch(() => null)) as Reported | null;
  const reported = call?.type?.replace(/^email\./, "") ?? "";
  const emailId = call?.data?.email_id;
  if (!Object.hasOwn(PROBLEMS, reported) || typeof emailId !== "string" || !UUID.test(emailId)) {
    return ignored();
  }

  const { data: email, error } = await new Resend(apiKey).emails.get(emailId);
  if (error?.name === "not_found") return ignored();
  if (error || !email) {
    console.error("[email] can't confirm a delivery problem with Resend", error);
    return NextResponse.json({ error: "Could not confirm with Resend" }, { status: 502 });
  }
  const tag = (name: string) => email.tags?.find((t) => t.name === name)?.value;
  const clubId = tag("club_id");
  const kind = tag("kind");
  const address = email.to[0];
  if (!clubId || !kind || !address || kind === "copy" || kind === "alert") return ignored();
  // Resend's own record may trail the call: let it call again.
  if (email.last_event !== reported) {
    return NextResponse.json({ error: "Not confirmed yet" }, { status: 503 });
  }

  const to = await copiesEmail(clubId);
  if (!to) return ignored();

  const admin = createAdminClient();
  const [{ data: club }, { data: members }, { data: guests }] = await Promise.all([
    admin.from("clubs").select("name").eq("id", clubId).maybeSingle(),
    admin
      .from("memberships")
      .select("full_name")
      .eq("club_id", clubId)
      .ilike("email", ilikeExact(address))
      .limit(1),
    admin
      .from("guests")
      .select("full_name")
      .eq("club_id", clubId)
      .ilike("email", ilikeExact(address))
      .limit(1),
  ]);
  if (!club) return ignored();

  const d = call?.data;
  const sent = await sendDeliveryAlert({
    to,
    clubName: club.name as string,
    clubId,
    kind,
    address,
    name: (members?.[0]?.full_name ?? guests?.[0]?.full_name ?? null) as string | null,
    what: PROBLEMS[reported],
    reason: d?.bounce?.message ?? d?.failed?.reason ?? d?.suppressed?.message ?? null,
    eventId: `${emailId}-${reported}`,
  });
  return sent
    ? NextResponse.json({ alerted: true })
    : NextResponse.json({ error: "Alert not sent" }, { status: 500 });
}
