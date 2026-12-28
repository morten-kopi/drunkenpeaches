"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin, errorMessage } from "@/lib/action-helpers";
import { canonicalTimeZone } from "@/lib/format";
import { QUESTIONNAIRE_CLOSE_DAYS } from "@/lib/questionnaire";
import type { FormState } from "./auth";

const settingsSchema = z.object({
  name: z.string().min(2, "Club name is too short").max(80),
  cutoffDays: z.coerce.number().int().min(0).max(30),
  committeePriorityDays: z.coerce.number().int().min(0).max(60),
  membersOnlyDays: z.coerce.number().int().min(0).max(90),
  guestsPhaseDays: z.coerce.number().int().min(0).max(90),
  questionnaireCloseDays: z.coerce
    .number()
    .int()
    .min(QUESTIONNAIRE_CLOSE_DAYS.min, "The questionnaire stays open at least 1 day")
    .max(QUESTIONNAIRE_CLOSE_DAYS.max, "The questionnaire closes within 60 days"),
  copiesEmail: z.union([
    z.literal(""),
    z.email("Enter a valid email for the copies, or leave it empty"),
  ]),
  timezone: z
    .string()
    .trim()
    .transform((tz, ctx) => {
      const canonical = canonicalTimeZone(tz);
      if (!canonical) {
        ctx.addIssue({
          code: "custom",
          message: "Unknown time zone. Use a name like Asia/Singapore.",
        });
        return z.NEVER;
      }
      return canonical;
    }),
});

export async function updateClubSettingsAction(
  slug: string,
  _prev: FormState,
  formData: FormData
): Promise<FormState> {
  try {
    const ctx = await requireAdmin(slug);
    const parsed = settingsSchema.safeParse({
      name: formData.get("name"),
      cutoffDays: formData.get("cutoffDays"),
      committeePriorityDays: formData.get("committeePriorityDays"),
      membersOnlyDays: formData.get("membersOnlyDays"),
      guestsPhaseDays: formData.get("guestsPhaseDays"),
      questionnaireCloseDays: formData.get("questionnaireCloseDays"),
      copiesEmail: String(formData.get("copiesEmail") ?? "").trim(),
      timezone: formData.get("timezone"),
    });
    if (!parsed.success) return { error: parsed.error.issues[0].message };
    const d = parsed.data;
    const { error } = await ctx.supabase
      .from("clubs")
      .update({
        name: d.name,
        signup_cutoff_days: d.cutoffDays,
        committee_priority_days: d.committeePriorityDays,
        members_only_days: d.membersOnlyDays,
        guests_phase_days: d.guestsPhaseDays,
        questionnaire_close_days: d.questionnaireCloseDays,
        copies_email: d.copiesEmail || null,
      })
      .eq("id", ctx.club.id);
    if (error) return { error: error.message };

    // Through the RPC so upcoming lunches keep their local window times.
    if (d.timezone !== ctx.club.timezone) {
      const { error: tzError } = await ctx.supabase.rpc("set_club_timezone", {
        p_club: ctx.club.id,
        p_timezone: d.timezone,
      });
      if (tzError) return { error: tzError.message };
    }
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath(`/c/${slug}/settings`);
  return {};
}
