import { Resend } from "resend";
import { fmtDateShort } from "@/lib/format";
import { createAdminClient } from "@/lib/supabase/admin";
import { questionnaireUrl } from "@/lib/questionnaire";
import {
  contentFor,
  emailDef,
  committeeNote,
  emailHtml,
  guestsSentence,
  plural,
  renderBody,
  renderHeading,
  renderSubject,
  type EmailContent,
  type EmailKey,
} from "@/lib/email-templates";

// All notification emails. If RESEND_API_KEY isn't configured the app still
// works: emails are logged and skipped (handy in dev/preview). The wording of
// every club email comes from lib/email-templates.ts, or from the club's own
// edit of it in Settings.

const FROM = () => process.env.EMAIL_FROM ?? "Drunken Peaches <onboarding@resend.dev>";
const APP_URL = () => process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

export type EmailClub = { id: string; name: string };

/** The lunch fields emails mention. */
export type EmailLunch = {
  id: string;
  clubSlug: string;
  title: string;
  lunchDate: string;
  startTime: string;
  venueName: string | null;
  venueAddress?: string | null;
};

/** `name` greets them in the email; `fullName` lists them in the committee's copy. */
export type Recipient = { email: string; name: string; fullName?: string };

/** Stands in for the recipient in the committee's copy. */
const BLANK: Recipient = { email: "", name: "[name]" };

/** A moment shown two ways: "Thu 15 Oct 2026" and "Thu 15 Oct 2026, 12:15". */
export type Moment = { day: string; at: string };

/** What Resend hands back with a delivery problem, see /api/webhooks/resend. */
type SendOptions = {
  clubId?: string;
  /** An EmailKey, "sign_in_code", "copy" or "alert". */
  kind: string;
  replyTo?: string | null;
  /** Resend sends an email with a key it has seen in the last day only once. */
  idempotencyKey?: string;
};

function envelope({ clubId, kind, replyTo }: SendOptions) {
  return {
    from: FROM(),
    ...(replyTo ? { replyTo } : {}),
    tags: [{ name: "kind", value: kind }, ...(clubId ? [{ name: "club_id", value: clubId }] : [])],
  };
}

/** False when Resend refused the email. Skipped without RESEND_API_KEY counts as sent. */
async function send(
  to: string,
  subject: string,
  html: string,
  options: SendOptions
): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[email skipped — no RESEND_API_KEY] to=${to} subject="${subject}"`);
    return true;
  }
  try {
    const resend = new Resend(apiKey);
    const { error } = await resend.emails.send(
      { ...envelope(options), to, subject, html },
      options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined
    );
    if (error) {
      console.error(`[email failed] to=${to} subject="${subject}"`, error);
      return false;
    }
    return true;
  } catch (err) {
    // Email failures must never break the member-facing flow.
    console.error(`[email failed] to=${to} subject="${subject}"`, err);
    return false;
  }
}

/** One email to one member or guest about the club; replies go to the copies address. */
async function sendClubEmail(
  to: string,
  message: { subject: string; html: string },
  club: EmailClub,
  key: EmailKey
) {
  return send(to, message.subject, message.html, {
    clubId: club.id,
    kind: key,
    replyTo: await copiesEmail(club.id),
  });
}

/**
 * An email to a group: one per recipient, sent in batches (Resend takes up to
 * 100 per call), then one copy to the club's copies address. `blank` stands in
 * for the recipient in the copy. False when Resend accepted none of them, so
 * the caller can try again later. Without RESEND_API_KEY nothing is sent and
 * it counts as done.
 */
async function sendGroup<R extends Recipient>(opts: {
  key: EmailKey;
  club: EmailClub;
  recipients: R[];
  blank: R;
  message: (r: R) => { subject: string; html: string };
}): Promise<boolean> {
  const { key, club, recipients, message } = opts;
  if (!recipients.length) return true;
  const copyTo = await copiesEmail(club.id);
  const apiKey = process.env.RESEND_API_KEY;
  const accepted: R[] = [];
  const refused: R[] = [];
  if (!apiKey) {
    for (const r of recipients) {
      console.log(`[email skipped — no RESEND_API_KEY] to=${r.email} subject="${message(r).subject}"`);
    }
    accepted.push(...recipients);
  } else {
    const resend = new Resend(apiKey);
    const shared = envelope({ clubId: club.id, kind: key, replyTo: copyTo });
    for (let i = 0; i < recipients.length; i += 100) {
      const chunk = recipients.slice(i, i + 100);
      const emails = chunk.map((r) => ({ ...shared, to: r.email, ...message(r) }));
      try {
        const { error } = await resend.batch.send(emails);
        if (error) console.error(`[email batch failed] subject="${emails[0].subject}"`, error);
        (error ? refused : accepted).push(...chunk);
      } catch (err) {
        console.error(`[email batch failed] subject="${emails[0].subject}"`, err);
        refused.push(...chunk);
      }
    }
  }
  if (!accepted.length) return false;

  if (copyTo) {
    const m = message(opts.blank);
    const names = (list: R[]) => list.map((r) => r.fullName || r.name || r.email).join(", ");
    const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
    const lines = [`Sent to ${people(accepted.length)}: ${names(accepted)}.`];
    if (refused.length) lines.push(`Not sent to ${people(refused.length)}: ${names(refused)}.`);
    await send(copyTo, `Copy: ${m.subject}`, committeeNote(lines) + m.html, {
      clubId: club.id,
      kind: "copy",
    });
  }
  return true;
}

/** Tells the club's copies address that an email did not reach someone. */
export async function sendDeliveryAlert(opts: {
  to: string;
  clubId: string;
  clubName: string;
  kind: string;
  address: string;
  name: string | null;
  what: string;
  reason: string | null;
  /** The email and its problem: Resend may repeat a call, the alert goes once. */
  eventId: string;
}): Promise<boolean> {
  // Named by its kind, never its subject: a sign-in email's subject holds the code.
  const email = opts.kind === "sign_in_code" ? "Sign-in code" : emailDef(opts.kind)?.name ?? "Email";
  const who = opts.name ?? opts.address;
  return send(
    opts.to,
    `Email problem: ${who}`,
    emailHtml({
      heading: "Email problem",
      body: renderBody("**{email}** to {who}.\n\n{what}\n\n{reason}", {
        email,
        who: opts.name ? `${opts.name} (${opts.address})` : opts.address,
        what: opts.what,
        reason: opts.reason ? `Reason given: ${opts.reason}` : "",
      }),
      clubName: opts.clubName,
    }),
    { clubId: opts.clubId, kind: "alert", idempotencyKey: `alert-${opts.eventId}` }
  );
}

// ---------- the club's wording ------------------------------------------------

// A burst of emails (say a lunch change to forty members) reads the wording once.
const recent = new Map<string, { at: number; content: Promise<EmailContent> }>();

function wording(clubId: string, key: EmailKey): Promise<EmailContent> {
  const id = `${clubId}:${key}`;
  const hit = recent.get(id);
  if (hit && Date.now() - hit.at < 5000) return hit.content;
  const def = emailDef(key)!;
  const content = (async () => {
    try {
      const { data, error } = await createAdminClient()
        .from("email_templates")
        .select("subject, heading, body")
        .eq("club_id", clubId)
        .eq("key", key)
        .maybeSingle();
      if (error) throw error;
      return contentFor(def, data);
    } catch (err) {
      // The default wording beats no email at all.
      console.error(`[email] using the default ${key} wording`, err);
      return contentFor(def, null);
    }
  })();
  recent.set(id, { at: Date.now(), content });
  return content;
}

/**
 * The address that follows the club's emails (clubs.copies_email), or null.
 * Never blocks an email: if it can't be read there is no copy.
 */
const recentCopies = new Map<string, { at: number; email: Promise<string | null> }>();

export function copiesEmail(clubId: string): Promise<string | null> {
  const hit = recentCopies.get(clubId);
  if (hit && Date.now() - hit.at < 5000) return hit.email;
  const email = (async () => {
    try {
      const { data, error } = await createAdminClient()
        .from("clubs")
        .select("copies_email")
        .eq("id", clubId)
        .maybeSingle();
      if (error) throw error;
      return (data?.copies_email as string | null) ?? null;
    } catch (err) {
      console.error("[email] no copies address", err);
      return null;
    }
  })();
  recentCopies.set(clubId, { at: Date.now(), email });
  return email;
}

function compose(
  content: EmailContent,
  values: Record<string, string>,
  clubName: string,
  button?: { label: string; url: string }
) {
  return {
    subject: renderSubject(content.subject, values),
    html: emailHtml({
      heading: renderHeading(content.heading, values),
      body: renderBody(content.body, values),
      clubName,
      button,
    }),
  };
}

function fmtDate(date: string) {
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

/** Placeholder values every lunch email shares. */
function lunchValues(club: EmailClub, lunch: EmailLunch, name: string) {
  const venue = lunch.venueName || "a venue to be announced";
  return {
    name: name || "member",
    club: club.name,
    lunch: lunch.title,
    date: fmtDate(lunch.lunchDate),
    date_short: fmtDateShort(lunch.lunchDate),
    time: lunch.startTime.slice(0, 5),
    venue,
    venue_address: [venue, lunch.venueAddress].filter(Boolean).join(", "),
  };
}

function lunchButton(lunch: EmailLunch, label = "View lunch") {
  return {
    label,
    url: `${APP_URL()}/c/${lunch.clubSlug}/lunches/${lunch.id}`,
  };
}

// ---------- account emails (fixed wording, no club) ----------------------------

export async function sendPasswordResetEmail(opts: { to: string; resetLink: string }) {
  await send(
    opts.to,
    "Reset your password",
    emailHtml({
      heading: "Reset your password",
      body: `<p>Click below to choose a new password:</p>
       <p style="margin: 24px 0;">
         <a href="${opts.resetLink}" style="background: #1c1917; color: #fafaf9; padding: 12px 24px; text-decoration: none; border-radius: 6px;">Reset password</a>
       </p>
       <p style="font-size: 13px; color: #78716c;">If you did not ask for this, you can ignore this email.</p>`,
    }),
    { kind: "password_reset" }
  );
}

/**
 * The sign-in code, with a button that does the same. The code is in the
 * subject too, so a phone shows it in the notification. Never copied to the
 * committee, and no reply-to: a reply would quote the code.
 */
export async function sendSignInCodeEmail(opts: {
  to: string;
  code: string;
  link: string;
  clubId?: string;
  clubName?: string;
}) {
  await send(
    opts.to,
    `Your sign-in code: ${opts.code}`,
    emailHtml({
      heading: "Your sign-in code",
      body: `<p style="margin: 0 0 16px;">Enter this code on the sign-in page:</p>
       <p style="margin: 0 0 16px; font-family: 'Courier New', monospace; font-size: 32px; font-weight: 600; letter-spacing: 6px;">${opts.code.replace(/\D/g, "")}</p>
       <p style="margin: 0 0 16px;">Or sign in with the button below. The code and the button work once.</p>
       <p style="margin: 0 0 16px; font-size: 13px; color: #78716c;">If you did not ask to sign in, you can ignore this email.</p>`,
      clubName: opts.clubName,
      button: { label: "Sign in", url: opts.link },
    }),
    { clubId: opts.clubId, kind: "sign_in_code" }
  );
}

// ---------- club emails --------------------------------------------------------

export async function sendSignupConfirmed(opts: {
  to: string;
  name: string;
  club: EmailClub;
  lunch: EmailLunch;
  guestCount: number;
  guestNames?: string | null;
}) {
  const m = compose(
    await wording(opts.club.id, "signup_confirmed"),
    {
      ...lunchValues(opts.club, opts.lunch, opts.name),
      guests: guestsSentence(opts.guestCount, opts.guestNames ?? null),
    },
    opts.club.name
  );
  await sendClubEmail(opts.to, m, opts.club, "signup_confirmed");
}

export async function sendWaitlisted(opts: {
  to: string;
  name: string;
  club: EmailClub;
  lunch: EmailLunch;
}) {
  const m = compose(
    await wording(opts.club.id, "waitlisted"),
    lunchValues(opts.club, opts.lunch, opts.name),
    opts.club.name
  );
  await sendClubEmail(opts.to, m, opts.club, "waitlisted");
}

export async function sendPromoted(opts: {
  to: string;
  name: string;
  club: EmailClub;
  lunch: EmailLunch;
}) {
  const m = compose(
    await wording(opts.club.id, "promoted"),
    lunchValues(opts.club, opts.lunch, opts.name),
    opts.club.name
  );
  await sendClubEmail(opts.to, m, opts.club, "promoted");
}

/** To a guest once their seat is confirmed. False when Resend refused it. */
export async function sendGuestConfirmed(opts: {
  to: string;
  name: string;
  host: string;
  club: EmailClub;
  lunch: EmailLunch;
}) {
  const m = compose(
    await wording(opts.club.id, "guest_confirmed"),
    { ...lunchValues(opts.club, opts.lunch, opts.name), name: opts.name, host: opts.host },
    opts.club.name
  );
  return sendClubEmail(opts.to, m, opts.club, "guest_confirmed");
}

/** Members confirmed or waitlisted, and their confirmed guests. */
export async function sendLunchCancelled(opts: {
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
}) {
  const content = await wording(opts.club.id, "lunch_cancelled");
  return sendGroup({
    key: "lunch_cancelled",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(content, lunchValues(opts.club, opts.lunch, r.name), opts.club.name),
  });
}

/** Members confirmed or waitlisted, and their confirmed guests. */
export async function sendLunchChanged(opts: {
  /** Guests can't sign in, so they get no button. */
  recipients: (Recipient & { isGuest?: boolean })[];
  club: EmailClub;
  lunch: EmailLunch;
  /** One line per change, e.g. "New date: Friday 4 December 2026". */
  changes: string[];
}) {
  const content = await wording(opts.club.id, "lunch_changed");
  return sendGroup({
    key: "lunch_changed",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK as Recipient & { isGuest?: boolean },
    message: (r) =>
      compose(
        content,
        { ...lunchValues(opts.club, opts.lunch, r.name), changes: opts.changes.join("\n") },
        opts.club.name,
        r.isGuest ? undefined : lunchButton(opts.lunch)
      ),
  });
}

// ---------- scheduled reminders (sent by /api/cron/reminders) ----------------

/** The day before committee registration opens. Committee only. */
export async function sendCommitteeOpensReminder(opts: {
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
  opens: Moment;
  membersOpen: Moment | null;
}) {
  const content = await wording(opts.club.id, "committee_opens");
  return sendGroup({
    key: "committee_opens",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(
        content,
        {
          ...lunchValues(opts.club, opts.lunch, r.name),
          opens: opts.opens.at,
          opens_day: opts.opens.day,
          members_follow: opts.membersOpen
            ? `All members can sign up from ${opts.membersOpen.at}.`
            : "",
        },
        opts.club.name,
        lunchButton(opts.lunch)
      ),
  });
}

/**
 * Committee registration opened without the reminder above, usually because
 * the lunch was released late. Committee members not yet signed up.
 */
export async function sendCommitteeOpenNow(opts: {
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
  membersOpen: Moment;
}) {
  const content = await wording(opts.club.id, "committee_open_now");
  const button = lunchButton(opts.lunch, emailDef("committee_open_now")!.button);
  return sendGroup({
    key: "committee_open_now",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(
        content,
        {
          ...lunchValues(opts.club, opts.lunch, r.name),
          members_follow: `All members can sign up from ${opts.membersOpen.at}.`,
        },
        opts.club.name,
        button
      ),
  });
}

type MembersOpen = {
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
  opens: Moment;
  /** Null when the lunch takes no guests. */
  guests: { maxPerMember: number; opens: Moment | null } | null;
};

function membersOpenValues(opts: MembersOpen, name: string) {
  const guestRule = !opts.guests
    ? "No guests at this lunch."
    : opts.guests.opens
      ? `Guests can be added from ${opts.guests.opens.at}, if there is space.`
      : `Each member can bring up to ${plural(opts.guests.maxPerMember, "guest")}, if there is space.`;
  return {
    ...lunchValues(opts.club, opts.lunch, name),
    opens: opts.opens.at,
    opens_day: opts.opens.day,
    guest_rule: guestRule,
  };
}

/**
 * The day before member registration opens. Every active member. No button:
 * there is nothing to do yet.
 */
export async function sendMembersOpenReminder(opts: MembersOpen) {
  const content = await wording(opts.club.id, "members_open");
  return sendGroup({
    key: "members_open",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(content, membersOpenValues(opts, r.name), opts.club.name),
  });
}

/**
 * The moment member registration opens (sent by /api/cron/open). Every
 * active member not yet signed up.
 */
export async function sendMembersOpenNow(opts: MembersOpen) {
  const content = await wording(opts.club.id, "members_open_now");
  const button = lunchButton(opts.lunch, emailDef("members_open_now")!.button);
  return sendGroup({
    key: "members_open_now",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(content, membersOpenValues(opts, r.name), opts.club.name, button),
  });
}

/** The day before guests may be added, when seats are free. Every active member. */
export async function sendGuestsOpenReminder(opts: {
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
  opens: Moment;
  maxPerMember: number;
  seatsLeft: number;
}) {
  const content = await wording(opts.club.id, "guests_open");
  return sendGroup({
    key: "guests_open",
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(
        content,
        {
          ...lunchValues(opts.club, opts.lunch, r.name),
          opens: opts.opens.at,
          opens_day: opts.opens.day,
          max_guests: plural(opts.maxPerMember, "guest"),
          seats_free: `${plural(opts.seatsLeft, "seat")} ${opts.seatsLeft === 1 ? "is" : "are"} still free`,
        },
        opts.club.name,
        lunchButton(opts.lunch)
      ),
  });
}

/**
 * The questionnaire: the morning after the lunch ("lunch_questionnaire"), and
 * the reminder the day before it closes ("questionnaire_reminder"). Members
 * who had a seat and haven't answered yet. lastDay is the last day to answer.
 */
export async function sendQuestionnaireRequest(opts: {
  key: "lunch_questionnaire" | "questionnaire_reminder";
  recipients: Recipient[];
  club: EmailClub;
  lunch: EmailLunch;
  lastDay: string;
}) {
  const content = await wording(opts.club.id, opts.key);
  const button = {
    label: emailDef(opts.key)!.button!,
    url: questionnaireUrl(opts.lunch.clubSlug, opts.lunch.id),
  };
  return sendGroup({
    key: opts.key,
    club: opts.club,
    recipients: opts.recipients,
    blank: BLANK,
    message: (r) =>
      compose(
        content,
        {
          ...lunchValues(opts.club, opts.lunch, r.name),
          closes: fmtDateShort(opts.lastDay),
        },
        opts.club.name,
        button
      ),
  });
}

/** The day before the lunch. Everyone with a confirmed place. */
export async function sendLunchReminder(opts: {
  recipients: (Recipient & { guestCount: number; guestNames: string | null })[];
  club: EmailClub;
  lunch: EmailLunch;
}) {
  const content = await wording(opts.club.id, "lunch_reminder");
  return sendGroup({
    key: "lunch_reminder",
    club: opts.club,
    recipients: opts.recipients,
    blank: { ...BLANK, guestCount: 0, guestNames: null },
    message: (r) =>
      compose(
        content,
        {
          ...lunchValues(opts.club, opts.lunch, r.name),
          guests: guestsSentence(r.guestCount, r.guestNames),
        },
        opts.club.name,
        lunchButton(opts.lunch)
      ),
  });
}
