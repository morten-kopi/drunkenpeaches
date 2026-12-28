import { NextResponse, type NextRequest } from "next/server";
import { Resend, type WebhookEventPayload } from "resend";
import { ilikeExact } from "@/lib/action-helpers";
import { copiesEmail, sendDeliveryAlert } from "@/lib/email";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** What went wrong, in the committee's words, with the mail server's reason. */
function problemOf(event: WebhookEventPayload) {
  switch (event.type) {
    case "email.bounced":
      return { what: "The receiving mail server rejected it.", reason: event.data.bounce?.message };
    case "email.failed":
      return { what: "It could not be sent.", reason: event.data.failed?.reason };
    case "email.suppressed":
      return {
        what: "It was not sent, because an earlier email to this address bounced or was marked as spam.",
        reason: event.data.suppressed?.message,
      };
    case "email.complained":
      return {
        what: "It arrived, but was marked as spam. Later emails to this address may be stopped.",
        reason: undefined,
      };
    default:
      return null;
  }
}

/**
 * Called by Resend when an email bounces, fails, is suppressed or is marked
 * as spam. Alerts the club's copies address (clubs.copies_email). The club
 * and the kind of email are read from the tags lib/email.ts puts on what it
 * sends; anything without them, and the copies and alerts themselves, is
 * ignored. A failed alert answers 500, so Resend calls again.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const apiKey = process.env.RESEND_API_KEY;
  if (!secret || !apiKey) {
    return NextResponse.json({ error: "Not configured" }, { status: 503 });
  }

  const id = request.headers.get("svix-id") ?? "";
  let event: WebhookEventPayload;
  try {
    event = new Resend(apiKey).webhooks.verify({
      payload: await request.text(),
      headers: {
        id,
        timestamp: request.headers.get("svix-timestamp") ?? "",
        signature: request.headers.get("svix-signature") ?? "",
      },
      webhookSecret: secret,
    });
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  const problem = problemOf(event);
  if (!problem || !("to" in event.data)) return NextResponse.json({ ignored: true });
  const tags = "tags" in event.data ? event.data.tags : undefined;
  const clubId = tags?.club_id;
  const kind = tags?.kind;
  const address = event.data.to[0];
  if (!clubId || !kind || !address || kind === "copy" || kind === "alert") {
    return NextResponse.json({ ignored: true });
  }

  const to = await copiesEmail(clubId);
  if (!to) return NextResponse.json({ ignored: true });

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
  if (!club) return NextResponse.json({ ignored: true });

  const sent = await sendDeliveryAlert({
    to,
    clubName: club.name as string,
    clubId,
    kind,
    address,
    name: (members?.[0]?.full_name ?? guests?.[0]?.full_name ?? null) as string | null,
    what: problem.what,
    reason: problem.reason ?? null,
    eventId: id,
  });
  return sent
    ? NextResponse.json({ alerted: true })
    : NextResponse.json({ error: "Alert not sent" }, { status: 500 });
}
