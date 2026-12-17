import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getClubContext } from "@/lib/club-context";
import { createClient } from "@/lib/supabase/server";
import { initials } from "@/lib/format";
import type { Membership } from "@/lib/types";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/status-badge";
import {
  AttendanceHistory,
  type AttendanceItem,
} from "@/components/attendance-history";
import { appearanceItems, guestAppearances } from "@/lib/guest-history";
import { MemberEditForm } from "./member-edit-form";
import { SignInLink } from "./sign-in-link";

export const metadata: Metadata = { title: "Member" };

export default async function MemberDetailPage({
  params,
}: {
  params: Promise<{ club: string; id: string }>;
}) {
  const { club: slug, id } = await params;
  const ctx = await getClubContext(slug);
  if (!ctx.isCommittee) notFound();

  const supabase = await createClient();
  const { data: memberData } = await supabase
    .from("memberships")
    .select("*")
    .eq("id", id)
    .eq("club_id", ctx.club.id)
    .single();
  if (!memberData) notFound();
  const member = memberData as Membership;

  const { data: signupHistory } = await supabase
    .from("signups")
    .select(
      "id, status, attended, guest_count, lunches(id, title, lunch_date, status)"
    )
    .eq("membership_id", id)
    .order("created_at", { ascending: false })
    .limit(50);

  const attendance: AttendanceItem[] = (signupHistory ?? [])
    .map((h) => ({
      raw: h,
      lunch: h.lunches as unknown as {
        id: string;
        title: string;
        lunch_date: string;
        status: string;
      } | null,
    }))
    .filter((h) => h.lunch && h.raw.status !== "cancelled")
    .map((h) => ({
      id: h.raw.id,
      date: h.lunch!.lunch_date,
      title: h.lunch!.title,
      status: h.raw.status,
      attended: h.raw.attended,
      href: `/c/${slug}/lunches/${h.lunch!.id}`,
    }));

  // Lunches they came to as a guest, before they joined.
  const { data: guestRows } = await supabase
    .from("guests")
    .select("id")
    .eq("club_id", ctx.club.id)
    .eq("membership_id", id);
  const asGuest = appearanceItems(
    await guestAppearances(
      supabase,
      ctx.club.id,
      (guestRows ?? []).map((g) => g.id as string)
    ),
    slug
  );
  const history = [...attendance, ...asGuest].sort((a, b) =>
    b.date.localeCompare(a.date)
  );

  const isSelf = member.id === ctx.membership.id;
  // The same members who can ask for a sign-in code themselves.
  const canGetSignInLink =
    ctx.isAdmin &&
    !isSelf &&
    !!member.user_id &&
    (member.status === "active" || member.status === "invited");

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-4">
        <Avatar size="lg">
          <AvatarFallback className="bg-primary/10 text-primary">
            {initials(member.full_name || member.email)}
          </AvatarFallback>
        </Avatar>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-h1 text-foreground">
              {member.full_name || member.email}
            </h1>
            <StatusBadge status={member.status} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>Member since {member.joined_on.slice(0, 4)}</span>
            {member.function ? <span>{member.function}</span> : null}
            <Badge variant="secondary" className="capitalize">
              {member.role}
            </Badge>
            {member.is_admin ? <Badge variant="secondary">Admin</Badge> : null}
          </div>
        </div>
      </div>

      {ctx.isAdmin ? (
        <MemberEditForm slug={slug} member={member} isSelf={isSelf} />
      ) : (
        <div className="max-w-2xl space-y-1 text-sm text-muted-foreground">
          <p>{member.email}</p>
          {member.phone ? <p>{member.phone}</p> : null}
          {member.comments ? (
            <p className="whitespace-pre-line text-foreground/90">{member.comments}</p>
          ) : null}
        </div>
      )}

      {canGetSignInLink ? (
        <SignInLink
          slug={slug}
          membershipId={member.id}
          name={member.first_name || member.full_name || member.email}
        />
      ) : null}

      <AttendanceHistory items={history} />
    </div>
  );
}
