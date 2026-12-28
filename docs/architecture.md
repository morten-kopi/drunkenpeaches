# Architecture

Living technical companion to [vision.md](./vision.md). Records stack and key technical
decisions as they're made. Singapore product baseline (what to build next):
[plans/singapore-bsb-roadmap-2026.md](./plans/singapore-bsb-roadmap-2026.md).

## Stack (decided)

| Layer | Choice | Notes |
| --- | --- | --- |
| **Language** | TypeScript end-to-end | One language across FE + server |
| **Framework** | Next.js (App Router) | Full-stack — FE + server logic in one app |
| **Backend** | Next.js Server Actions + Route Handlers | **No separate backend service** |
| **UI** | Tailwind CSS v4 + shadcn/ui (base-ui) | "Editorial wine-cellar" design system, light + dark, mobile-first — see [Design system](#design-system-ui-2026-redesign) |
| **Database** | Supabase (Postgres) | Also provides Auth, RLS, storage, edge functions |
| **Auth** | Supabase Auth: **emailed code or password** | Member's choice; see [Sign-in and sessions](#sign-in-and-sessions) |
| **Transactional email** | Resend | App notifications (confirmations, reminders) |
| **Hosting** | Vercel (app) + Supabase cloud (data) | Free tiers cover early scale comfortably |

## Multi-tenancy (foundational)

Tenant = **club/chapter**. Isolation is enforced at the **database** via Postgres
**Row-Level Security (RLS)**, not in application code.

- Every tenant-scoped table carries a **`club_id`**.
- A **`memberships`** table maps `user ↔ club ↔ role` (`member` | `committee`),
  plus an `is_admin` flag (see [Admins](#admins-00015)).
- RLS policies ensure a signed-in user can only read/write rows for clubs they belong to.
- **Club signup is switched off.** The self-serve flow (the person who signs up creates
  the club row and gets a `committee` membership) is parked, unrouted, in
  `app/_landing/signup/`. No RLS policy lets a user insert a club, so with it parked
  no new clubs can be created from the app.

## Server-side privileges

- **Member-facing reads/writes** go through the user's session → RLS enforces tenant + role.
- **Privileged operations** (adding members, admin actions) run **server-side** in
  Next.js using the Supabase **service-role key** — never exposed to the client.
- Business rules that must be reliable (waitlist auto-promotion, sign-up cutoff locking,
  capacity changes) live in **server-side logic**, not the client.

## Sign-in and sessions

- Members sign in with an emailed code or a password, whichever they prefer.
  The sign-in page (`app/login-form.tsx`) opens on the code; "Sign in with a
  password instead" switches, and the device remembers the method it last
  used (localStorage).
- **Code:** `sendSignInCodeAction` first checks the email is on a roster
  (an active or invited membership with an account), because
  `admin.generateLink` would create an account for an unknown email. The
  email goes through Resend with the code (also in the subject, so a
  phone shows it in the notification) and a Sign in button. The reply is the
  same for any email, so the form can't be used to find out who is a member.
  One email per address per minute, read from the account's
  `recovery_sent_at`. `verifySignInCodeAction` checks the code with
  `verifyOtp` (type `email`). A new code replaces the previous one.
- **How long codes and links last** is a Supabase Auth setting, not code:
  Authentication → Sign In / Providers → Email, "Email OTP Expiration".
  It is 86400 seconds (24 hours, Supabase's maximum) so a committee sign-in
  link still works the next day, and it covers every emailed code and link.
  "Email OTP Length" is 8 digits to offset the longer window; the code field
  accepts 6 to 10.
- **Emailed links** (invite, sign-in, password reset) open `/auth/confirm`, a
  page with a button. The link is used when the button is pressed
  (`confirmLinkAction`), not when the page opens: mail filters open links to
  scan them, which would use up a one-time link before the member clicks.
- **Sign-in link from the committee.** Some company mail filters hold back
  the sign-in email without telling the member. For them, a committee member
  opens the member's page and creates a sign-in link to send another way,
  such as WhatsApp (`createSignInLinkAction`); only admins can. It is the same one-time link
  as in the sign-in email, made for the account linked to the membership:
  it works once and replaces any code sent before. Offered for active and
  invited members with an account, not on your own page. Each one is logged
  as `[auth] committee membership … created a sign-in link`. It lasts 24
  hours (see "How long codes and links last").
- **Changing a member's email.** An admin edits it on the member's page
  (`changeMemberEmail` in `lib/member-email.ts`). The address is kept twice:
  on the account, which sign-in checks, and on the roster
  (`memberships.email`), which club emails go to. Sign-in sends no code when
  they differ, so both change together: the account first, set directly so
  Supabase sends no confirmation emails, then every membership of that
  account. If the roster update fails, the account's old address is put back.
  An address already on the roster or used by another account is refused.
  The password and signed-in devices keep working. Each change is logged as
  `[auth] committee membership … changed the email of membership …`. Guest
  records aren't relinked; the guest rules also match a member by email, so
  a guest record with the new address counts as the member.
- Every email sign-in activates the member's invited memberships. A member
  who joins this way sees the welcome page (`/auth/set-password`) first,
  where a password is optional.
- **New members get no email from the app.** The committee adds them
  (`inviteToClub` creates the account, status `invited`) and welcomes them
  personally; their first sign-in with an emailed code makes them active.
- **Passwords are optional.** Members set or change one on their profile.
  Imported members' temporary passwords keep working until they choose their
  own; `app_metadata.must_change_password` is cleared then, and forces
  nothing.
- **Sessions** use Supabase's defaults. The proxy (`lib/supabase/middleware.ts`)
  renews the hourly access token, and the refresh token doesn't expire, so a
  member stays signed in on a device until they sign out or clear its data.
  The session cookie lasts 400 days and is renewed on each visit. Only the
  server sets it: Safari caps cookies set by page scripts at 7 days, so the
  browser Supabase client stays out of sign-in. Supabase's session time-box
  and inactivity timeout (Authentication → Sessions) should stay off.

## Why this shape

- Smallest thing to build, run, and deploy for a solo/at-cost build — one codebase, one deploy.
- RLS is the cleanest answer to the multi-tenant isolation requirement (enforced in the DB).
- Mobile-friendly web covers members signing up on phones without a native app.

## Data model (implemented — `supabase/migrations/00001_init.sql`)

- **clubs** — the tenant. Club-level settings: `signup_cutoff_days` (default
  cutoff), `committee_priority_days` / `members_only_days` /
  `guests_phase_days` (default 2 / 14 / 14) for the three-phase sign-up
  windows (`supabase/migrations/00002_signup_phases.sql`), `timezone`, and
  `questionnaire_close_days` (00015, default 5): how long the questionnaire
  stays open after the lunch.
- **memberships** — `user ↔ club ↔ role` plus the member's club-scoped profile
  (name, phone, `function` for a club office). `role`
  (member/committee), `is_admin` (00015, see [Admins](#admins-00015)),
  `status` (invited/active/resigned/lapsed/removed — never hard-deleted).
- **venues** — the restaurants the club books: name, address, contact, room
  capacity, notes. `status` is `approved` (in use) or `archived` (a venue
  with lunch history is archived instead of deleted). Created from the
  Venues page or from the venue picker on the lunch form.
- **lunches** — venue, date/time, fixed `capacity`, `status`
  (draft → released → completed / cancelled; completed is set by the daily
  cron the morning after, see [Email](#email-resend-implemented)), `signup_opens_at` /
  `members_open_at` / `guests_open_at` / `signup_cutoff_at`, and the
  lunch's own guest decision (`guests_allowed`, `max_guests_per_member`;
  there is no club default since 00006). Phase logic lives in
  `lib/signup-phases.ts` and the `sign_up_with_guests` /
  `set_my_guests` RPCs. Committee may add their own names before the
  membership, but nobody adds guests before `guests_open_at`. Each lunch's
  window stands alone: members can sign up for every lunch that is open at
  the same time (00012 dropped the rule that only the earliest open lunch
  took member sign-ups).
- **signups** — one per member per lunch: confirmed/waitlisted/cancelled,
  `guest_count` (guests consume seats), `created_at` is the FCFS order,
  `attended` for history.
- **guests** (00008) — people members bring to lunches: first and last name,
  email. One row per person per club, matched on email, so a
  guest brought by two members is one record. Guests never log in and are
  not memberships. `membership_id` is set when the committee makes a guest a
  member (`inviteToClub` in `lib/invite.ts` links any guest with the invited
  email), and their guest lunches stay in the member's history.
- **Dietary notes are no longer used.** `memberships.dietary_notes` and
  `guests.dietary_notes` stay in the database with what was entered, but the
  app neither shows nor asks for them: not on forms, the restaurant list or
  the exports. `update_my_profile` still takes `p_dietary_notes`, so the
  profile action passes the stored value back unchanged.
- **signup_guests** (00008) — the guests on a signup. `signups.guest_count`
  stays the seat count every capacity rule reads; the sign-up functions keep
  it equal to the number of linked guests. Rows stay when a signup is
  cancelled, and readers skip cancelled signups. A guest is at a lunch once,
  whoever brings them. The free-text `signups.guest_names` was dropped in
  00010.
- **questionnaires** (00013, 00014) — the lunch questionnaire's questions,
  one row per version per club, as JSON (`questions`: rating questions with
  options, an optional `weight` and `required`; choice questions, whose
  options have a text `value`, a label and an optional colour (red, yellow
  or green), counted and never scored; and free-text questions; `intro` is
  shown above them). The first version rated 1 to 4; 00014's rates 1 to 5
  (Poor, Fair, Good, Very Good, Outstanding) and adds the choice "Will you
  come back?" (No, Maybe, Absolutely in red, yellow, green), an add-on to
  the rating that the results show as a pie chart. A check constraint (`questionnaire_questions_valid`)
  refuses a malformed set. There is no screen to edit them: to change the
  questions, insert a new row for the club, copied from the newest and
  edited. Never update a row a lunch already uses, so past results keep the
  questions and weights they were answered with. New lunches get the newest
  version; a lunch is pinned to it (`lunches.questionnaire_id`) by its first
  answer.
- **questionnaire_responses** (00013) — one per member per lunch, `answers`
  keyed by question key (a rating's option value, a choice's option value,
  a comment's text). Written
  only by `submit_questionnaire`: the lunch has the questionnaire on
  (`lunches.questionnaire_enabled`, the lunch form's toggle, on by default),
  is released or completed, has started and hasn't closed; the member had a confirmed seat
  and wasn't marked as no-show; required questions are answered and ratings
  are on the scale. Answering again replaces the answers. The committee reads
  all of them, a member their own. It closes at the end of the lunch
  date plus the club's `questionnaire_close_days` (00015), on the club's
  clock: `questionnaire_closes_at` in SQL, `questionnaireClosesAt` in
  `lib/questionnaire.ts`. After that the answers are final; the pages say
  so. The deadline is computed, not stored, so changing the setting moves it
  for every lunch, past ones included. The members' page is
  `/c/<club>/lunches/<id>/questionnaire` (the link the secretary shares in
  WhatsApp), the committee's results are at `…/questionnaire/results`: the
  totals and the comments, without names, times or anyone's own ratings. The
  overall score is each member's weighted average of the ratings, averaged
  over the members who answered (`lib/questionnaire.ts`). Venues show the
  same scores, pooled over every answer to their lunches: on each venue's
  card and page, and ranked on Venues → Rankings per calendar year of the
  lunch date, overall and per question. A year shows once it has answers, and
  the newest is the default. Each lunch is ranked on its own, so a venue that
  hosts twice has two places. Each answer is scored
  with its own version's weights; per-question rankings follow the question
  key, with the newest version's wording. Pooled scores are on the newest
  version's scale: a rating on another scale is stretched onto it end to
  end (on 1 to 5, a 4 of 4 counts as 5 and a 3 of 4 as 3.67), and the page
  says so when that happened. A lunch's own results stay on its version's
  scale. A venue's page also pools its "Will you come back?" answers into
  one pie.
- **Ratings from before the app** (00016) — answers without a member
  (`membership_id` null). The club's ratings sheet has only totals, so the
  imported rows add up to them: averages are exact, but one row is not one
  member's combination. The 2026 sheet's four options are stored by meaning
  on the five-point version: Excellent as Outstanding (5), Very Good as 4,
  Fair as 2 and Poor as 1; only Good (3) is new. Lunches from before the app
  are completed, with no sign-ups and the questionnaire off; the pages hide
  the seats and the roster of a completed lunch nobody signed up for.
- **Dropped in 00010**: `sign_up_for_lunch`, `update_my_guests` and
  `committee_add_signup`, replaced by the guest-aware functions in 00008.
- **Unused since 00006**, kept until a cleanup migration drops them:
  `tastings` (venue pipeline), `wines` and `lunch_wines` (the Cellar),
  `lunch_roles` and its RPCs (speaking roles), `memberships.wine_master`,
  `clubs.guests_allowed` and `clubs.max_guests_per_member`. All were empty
  or unread when the features were removed.

### Business rules live in SQL functions (SECURITY DEFINER)

Sign-up, cancel, waitlist auto-promotion, capacity change, cutoff and
guest-date enforcement are Postgres functions (`sign_up_with_guests`,
`set_my_guests`, `committee_add_signup_with_guests`, `committee_set_guests`,
`cancel_my_signup`, `promote_from_waitlist`, `set_lunch_capacity`,
`cancel_lunch`, …) so they are atomic (row-locked)
and cannot be bypassed from any client. `signups` has no direct write
policies at all. Promotion functions return who was promoted so the app
layer sends the notification emails.

### Admins (00015)

Admins run the club in the app; the rest of the committee only reads.
`memberships.is_admin` is separate from `role`: an admin need not be on the
committee, and the committee-only sign-up window follows the role, not the
flag (`ClubContext.committeeSignup`).

- **Admins** create, edit, release, complete and cancel lunches; set capacity
  and cutoff; add and remove attendees and their guests; mark attendance;
  manage members (including the admin flag), guests and venues; and change
  settings, emails and exports. Server actions check `requireAdmin`; the
  database checks `is_admin_of(club)` in every write policy and committee
  function.
- **The committee** sees everything it saw before: drafts, the full roster
  and member pages, guests, venues and rankings, the restaurant list and the
  questionnaire answers. `is_committee_of(club)` counts admins too, so an
  admin who isn't on the committee sees the same. In the app,
  `ClubContext.isCommittee` gates the committee's pages and `isAdmin` every
  control that changes something. Settings is admins only.
- 00015 made the President, Vice president, Secretary and Food Master admins
  (by `function`), and any club left without an active admin makes its
  active committee admins. An admin can't remove their own admin flag.
- The tables of removed features (`tastings`, `wines`, `lunch_wines`,
  `lunch_roles`) still use `is_committee_of`.

### RLS summary

- Helpers: `is_member_of(club)`, `is_committee_of(club)` (committee or
  admin), `is_admin_of(club)` (security definer to avoid policy recursion).
- Members read their club, roster, venues, non-draft lunches and signups;
  the committee additionally reads drafts; admins write everything (sign-up
  writes only via RPCs).
- Guests are committee-only tables. Members get guest names on a lunch
  through `lunch_guests()` (email and dietary notes stay null for them) and
  their own past guests through `previous_guests()` for the guest picker.
- Club creation and adding members run server-side with the service-role key.

### Email (Resend, implemented)

Sign-up confirmed, waitlisted, promoted from waitlist, guest
confirmed (to the guest, once per lunch, marked by
`signup_guests.confirmation_sent_at`), lunch changed/cancelled, the
questionnaire the morning after, sign-in code, password reset.

The wording of every club email (all but the sign-in code and password
reset, which are account emails) is editable by
admins in Settings → Emails. Defaults, placeholders, the "when / to whom"
copy and the renderer live in `lib/email-templates.ts`; a club's edits are
rows in `email_templates` (00009), one per edited email, and an email without
a row follows the defaults. The default wording uses no contractions
("you are", not "you're"). The club's name on top, the button and the
signature are added by `lib/email.ts` and can't be edited. Wording identical to the default is not
stored. Sending reads the table with the service role and falls back to the
default wording if it can't. A daily Vercel cron
(`/api/cron/reminders`, 09:00 Singapore) sends four reminders per released
lunch, each the day before on the club's clock and each once (migration
00007 adds a `*_reminder_sent_at` column per reminder):

| Reminder | Recipients | Marked by |
| --- | --- | --- |
| Committee registration opens (`signup_opens_at`) | Active committee | `committee_reminder_sent_at` |
| Member registration opens (`members_open_at`) | Every active member | `members_reminder_sent_at` |
| Guest registration opens (`guests_open_at`), only if the lunch takes guests and seats are free | Every active member | `guests_reminder_sent_at` |
| The lunch itself | Confirmed attendees | `reminder_sent_at` |

Moving a window on the lunch form clears its column, so the reminder goes
out again with the new time. Reminders go through Resend's batch endpoint.
No email on release (per vision). Emails no-op gracefully when
`RESEND_API_KEY` is unset, and the cron still marks reminders as sent, so
turning Resend on never sends a backlog. A reminder Resend rejects outright
(for example before a sending domain is verified) is unmarked and retried on
the next run, until its moment passes. The member reminder says "open
tomorrow", so it goes only on the day before; a missed day is covered by the
email below. It has no button, since there is nothing to do yet.

A missed committee reminder is caught up on the next run even after the
committee window has opened, until members can sign up. It then goes as
"Committee sign-ups now open", only to committee members not yet signed up,
and shares the `committee_reminder_sent_at` mark. This is what a lunch
released after its committee window opened gets.

**Sign-ups now open (00011).** At the moment member sign-ups open
(`members_open_at`), every active member without a confirmed or waitlisted
seat gets a "sign-ups now open" email with a "View lunch and sign up" button,
marked by `members_open_now_sent_at`. Vercel Hobby runs its cron once a day,
so this one is timed from the database: a pg_cron job runs every minute,
checks in SQL whether a released lunch opened in the last hour without the
email, and only then calls `/api/cron/open` through pg_net. The endpoint
sends and marks, and marks a lunch it skips too (sign-ups closed, or the lunch
released after members opened), so the job stops calling. The job reads the
app's address and `CRON_SECRET` from Supabase Vault (secrets `app_url` and
`cron_secret`), added by hand since the repo is public; without them it does
nothing. A second job deletes pg_cron run history older than a week. Moving
member sign-ups into the future clears the mark, so the email goes at the new
time.

**Copies, alerts and replies (00017).** `clubs.copies_email` (Settings →
Email copies) is one address that follows the club's emails. Every email to a
group (`sendGroup` in `lib/email.ts`: the reminders, sign-ups open, lunch
changed or cancelled, questionnaire) sends it one copy, with the names of the
recipients on top. Emails to one person (seat confirmed, waitlisted) are not
copied, and sign-in codes and password resets never are: whoever holds one can
sign in as that member. Club emails carry the address as reply-to; the sign-in
email does not, since a reply would quote the code.
For alerts, every email is tagged with `kind` and `club_id`, and Resend calls
`/api/webhooks/resend` when one bounces, fails, is suppressed or is marked as
spam. The call is only a hint: the route reads the email back from Resend with
`RESEND_API_KEY` (which must have full access) before it emails the address
who was not reached and why, so there is no webhook secret to keep. Password resets carry no club, so they
raise no alert. An email held back silently by a company filter raises none
either: to Resend it was delivered.

**Questionnaire (00013, 00015).** The same daily cron sends the
questionnaire the morning after a lunch with it turned on, to every active
member who had a confirmed seat, wasn't marked as no-show and hasn't
answered yet, marked by `questionnaire_email_sent_at`. The day before the
questionnaire closes it sends those still without an answer a reminder
("Rate the lunch: reminder"), marked by `questionnaire_reminder_sent_at`.
The reminder only follows an email sent on an earlier day, so with a short
deadline it is skipped rather than sent the same morning. Both emails carry
the last day to answer (`{closes}`). A refused send is retried on the next
run until the questionnaire closes. Lunches already past when 00013 ran have
the questionnaire off. Changing a lunch's date clears both marks.

**Completing lunches.** Last, the same daily cron marks every released lunch
whose date has passed on its club's clock as completed, so a lunch becomes
completed the morning after it. An admin can also do it earlier with "Mark
completed". Completed is what opens attendance (Present / No-show) on the
lunch page, and it closes the roster: no adding or removing members, and no
cancelling. The questionnaire runs for released and completed lunches alike.

## Design system (UI, 2026 redesign)

The front end is an **"editorial wine-cellar"** system (burgundy/oxblood +
parchment/cream, Fraunces serif display + Geist body), full **light and dark**
themes. Built front-end-only — no data-model/RLS/server-action changes. Full
per-phase notes live in [`docs/completions/`](./completions/).

- **Tokens, not hardcoded colors.** All color/elevation/motion is OKLCH CSS
  variables in `app/globals.css` (`@theme inline`): semantic surfaces
  (`background`/`card`/`primary`/`muted`/`accent`…), a `--gold` premium accent,
  a status set (`success`/`warning`/`danger`/`neutral`/`info` + foregrounds)
  shared by badges/dots/banners, two-tier `shadow-soft`/`shadow-lifted`
  (warm-tinted, theme-aware), and motion tokens (`--ease-out-quint`,
  `--duration-*`). A global `prefers-reduced-motion` guard collapses all motion.
- **Theming.** `next-themes` (`class` strategy, `system` default) via
  `components/theme-provider.tsx`; `ThemeToggle` in the nav and on the profile.
- **Typography.** Fraunces (`--font-fraunces` → `--font-heading`) for display/
  headings via `.text-display`/`.text-h1`/`.text-h2`/`.font-heading`; Geist Sans
  body, Geist Mono for the restaurant export block.
- **Primitives** (`components/ui/*`, base-ui based): refined Button (incl.
  `loading`, `gold`), Card (`hover`), Badge (`tone` + `dot`), Table, Select,
  Dialog, Skeleton — plus shared `PageHeader`, `EmptyState`, `SeatMeter`,
  `DataList` (responsive table→cards), `ConfirmDialog`/`ConfirmSubmit` (the
  `window.confirm` replacement), `LunchCard`, `AttendanceHistory`, `CopyButton`,
  `AuthShell`, and a `sonner` toast helper (`lib/toast.ts`).
- **Conventions.** Every in-app index page uses `PageHeader`; empties use
  `EmptyState`; every confirm is a branded `ConfirmDialog`; in-place form
  successes toast (`lib/use-success-toast.ts`); every `<select>` is the `Select`
  primitive (zero native selects / `window.confirm` remain); data-heavy routes
  have `loading.tsx` skeletons.

## Known v1 limitations
- A user who is added to a second club reuses their existing account and is
  activated immediately.
- No public application/nomination flow (by design, v1).
- Committee redirect/revalidate forms (lunch lifecycle, capacity/cutoff, venue
  archive/restore) surface success via the revalidated UI rather than a
  toast — toasts there would require changing the server actions (a redesign
  non-goal). Errors still surface via `?error=` banners.
