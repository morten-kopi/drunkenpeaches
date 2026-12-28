export type MemberRole = "member" | "committee";
export type MembershipStatus =
  | "invited"
  | "active"
  | "resigned"
  | "lapsed"
  | "removed";
/**
 * The venue_status enum still holds the old pipeline values (candidate,
 * tasting, rejected); migration 00006 moved every venue to one of these two.
 */
export type VenueStatus = "approved" | "archived";
export type LunchStatus = "draft" | "released" | "completed" | "cancelled";
export type SignupStatus = "confirmed" | "waitlisted" | "cancelled";

export interface Club {
  id: string;
  name: string;
  slug: string;
  signup_cutoff_days: number;
  /** Days after signup_opens_at before all members may sign up. */
  committee_priority_days: number;
  /** Days after members_open_at before guests may be added. */
  members_only_days: number;
  /** Days after guests_open_at until the existing signup cutoff. */
  guests_phase_days: number;
  /** IANA zone that lunch dates, start times and windows are read in. */
  timezone: string;
  /** Days after the lunch date that members can answer the questionnaire. */
  questionnaire_close_days: number;
  /** Gets copies of group emails, delivery alerts and replies. Null = nobody. */
  copies_email: string | null;
  created_at: string;
}

export interface Membership {
  id: string;
  club_id: string;
  user_id: string | null;
  email: string;
  first_name: string;
  last_name: string;
  /** Derived in Postgres from first_name and last_name; read-only. */
  full_name: string;
  phone: string | null;
  dietary_notes: string | null;
  /** Free-text club office, e.g. President. Separate from role. */
  function: string | null;
  /** Committee notes on the membership. */
  comments: string | null;
  role: MemberRole;
  /**
   * Runs the club in the app: lunches, attendees, members, venues, settings.
   * Separate from role: the rest of the committee only reads.
   */
  is_admin: boolean;
  status: MembershipStatus;
  joined_on: string;
  created_at: string;
}

export interface Venue {
  id: string;
  club_id: string;
  name: string;
  address: string | null;
  contact: string | null;
  default_capacity: number | null;
  notes: string | null;
  status: VenueStatus;
  created_at: string;
}

export interface Lunch {
  id: string;
  club_id: string;
  venue_id: string | null;
  title: string;
  lunch_date: string;
  start_time: string;
  capacity: number;
  status: LunchStatus;
  signup_opens_at: string | null;
  members_open_at: string | null;
  guests_open_at: string | null;
  signup_cutoff_at: string | null;
  /** Decided per lunch. Null only on a lunch saved before that rule; read as no. */
  guests_allowed: boolean | null;
  max_guests_per_member: number | null;
  notes: string | null;
  released_at: string | null;
  /** When the day-before reminder for the lunch itself went out. */
  reminder_sent_at: string | null;
  committee_reminder_sent_at: string | null;
  members_reminder_sent_at: string | null;
  /** When the "sign-ups now open" email went out, at members_open_at. */
  members_open_now_sent_at: string | null;
  guests_reminder_sent_at: string | null;
  /** Whether members who were at the lunch are asked to rate it. */
  questionnaire_enabled: boolean;
  /** The questionnaire version its answers use; set by the first answer. */
  questionnaire_id: string | null;
  /** When the questionnaire email went out, the morning after. */
  questionnaire_email_sent_at: string | null;
  /** When the reminder went out, the day before the questionnaire closes. */
  questionnaire_reminder_sent_at: string | null;
  created_at: string;
}

export interface QuestionnaireOption {
  value: number;
  label: string;
  hint?: string;
}

/** The colours a choice's option can have. */
export type ChoiceColor = "red" | "yellow" | "green";

export interface QuestionnaireChoiceOption {
  /** Stored as the answer. */
  value: string;
  label: string;
  color?: ChoiceColor;
}

export type QuestionnaireQuestion =
  | {
      key: string;
      type: "rating";
      label: string;
      /** How much the rating counts in the overall score. */
      weight?: number;
      required?: boolean;
      options: QuestionnaireOption[];
    }
  | {
      /** Counted, never scored, e.g. "Will you come back?". */
      key: string;
      type: "choice";
      label: string;
      required?: boolean;
      options: QuestionnaireChoiceOption[];
    }
  | { key: string; type: "text"; label: string; required?: boolean };

/** One version of the club's lunch questionnaire. Never edited once used. */
export interface Questionnaire {
  id: string;
  club_id: string;
  intro: string | null;
  questions: QuestionnaireQuestion[];
  created_at: string;
}

/** A rating's option value or a comment's text, by question key. */
export type QuestionnaireAnswers = Record<string, number | string>;

export interface QuestionnaireResponse {
  id: string;
  club_id: string;
  lunch_id: string;
  /** Null for ratings from before the app, where only totals are known. */
  membership_id: string | null;
  questionnaire_id: string;
  answers: QuestionnaireAnswers;
  created_at: string;
  updated_at: string;
}

export interface Signup {
  id: string;
  club_id: string;
  lunch_id: string;
  membership_id: string;
  status: SignupStatus;
  guest_count: number;
  added_by_committee: boolean;
  attended: boolean | null;
  created_at: string;
  cancelled_at: string | null;
}

/** A person a member brings to lunches. Never logs in; matched on email. */
export interface Guest {
  id: string;
  club_id: string;
  first_name: string;
  last_name: string;
  /** Derived in Postgres from first_name and last_name; read-only. */
  full_name: string;
  email: string;
  dietary_notes: string | null;
  /** Set once the committee makes the guest a member. */
  membership_id: string | null;
  upgraded_at: string | null;
  created_at: string;
}

/** A guest on a lunch, from lunch_guests(). Email and diet: committee only. */
export interface LunchGuest {
  signup_id: string;
  guest_id: string;
  full_name: string;
  email: string | null;
  dietary_notes: string | null;
}

/** A guest the guest picker can offer. */
export interface GuestOption {
  id: string;
  full_name: string;
}

/** Row returned by waitlist-promoting SQL functions. */
export interface PromotedMember {
  membership_id: string;
  email: string;
  full_name: string;
}

/** Guest policy for a lunch. Each lunch decides; there is no club default. */
export function guestPolicy(
  lunch: Pick<Lunch, "guests_allowed" | "max_guests_per_member">
) {
  const allowed = lunch.guests_allowed === true;
  return {
    allowed,
    maxPerMember: allowed ? (lunch.max_guests_per_member ?? 0) : 0,
  };
}

export function seatsTaken(signups: Pick<Signup, "status" | "guest_count">[]) {
  return signups
    .filter((s) => s.status === "confirmed")
    .reduce((sum, s) => sum + 1 + s.guest_count, 0);
}
