"use client";

import { useActionState } from "react";
import { updateClubSettingsAction } from "@/app/actions/settings";
import type { FormState } from "@/app/actions/auth";
import type { Club } from "@/lib/types";
import { QUESTIONNAIRE_CLOSE_DAYS } from "@/lib/questionnaire";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormError } from "@/components/form-error";
import { useSuccessToast } from "@/lib/use-success-toast";

export function SettingsForm({ slug, club }: { slug: string; club: Club }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    updateClubSettingsAction.bind(null, slug),
    {}
  );

  useSuccessToast(pending, state.error, "Settings saved");

  return (
    <form action={formAction} className="max-w-2xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Club</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="name">Club name</Label>
            <Input id="name" name="name" defaultValue={club.name} required />
          </div>
          <div className="space-y-2">
            <Label>Club URL</Label>
            <div className="flex h-9 items-center rounded-lg border border-border bg-muted/50 px-3 font-mono text-sm text-muted-foreground">
              /c/{club.slug}
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="timezone">Time zone</Label>
            <Input
              id="timezone"
              name="timezone"
              defaultValue={club.timezone}
              required
              className="w-64"
            />
            <p className="text-xs text-muted-foreground">
              Lunch times and sign-up windows follow this clock, for example
              Asia/Singapore. Changing it keeps each upcoming lunch&apos;s
              windows at the same local times.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sign-ups</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="committeePriorityDays">
              Committee-only window (days)
            </Label>
            <Input
              id="committeePriorityDays"
              name="committeePriorityDays"
              type="number"
              min={0}
              max={60}
              defaultValue={club.committee_priority_days ?? 2}
              className="w-24"
            />
            <p className="text-xs text-muted-foreground">
              From committee open, only the committee can sign up. After this many days, sign-ups open to all members.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="membersOnlyDays">Members window (days)</Label>
            <Input
              id="membersOnlyDays"
              name="membersOnlyDays"
              type="number"
              min={0}
              max={90}
              defaultValue={club.members_only_days ?? 14}
              className="w-24"
            />
            <p className="text-xs text-muted-foreground">
              After the committee window, members can sign up.
              Guests stay closed for this many days.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="guestsPhaseDays">Guests window (days)</Label>
            <Input
              id="guestsPhaseDays"
              name="guestsPhaseDays"
              type="number"
              min={0}
              max={90}
              defaultValue={club.guests_phase_days ?? 14}
              className="w-24"
            />
            <p className="text-xs text-muted-foreground">
              After the members window, guests can be added until the cutoff
              below, on lunches that allow them. Each lunch decides.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="cutoffDays">
              Default sign-up cutoff (days before the lunch)
            </Label>
            <Input
              id="cutoffDays"
              name="cutoffDays"
              type="number"
              min={0}
              max={30}
              defaultValue={club.signup_cutoff_days}
              className="w-24"
            />
            <p className="text-xs text-muted-foreground">
              After the cutoff, sign-ups and cancellations lock so you can
              confirm the final headcount with the restaurant. Each lunch can
              override the dates. Default timeline: open → committee{" "}
              {club.committee_priority_days}d → members{" "}
              {club.members_only_days}d → guests {club.guests_phase_days}d →
              cutoff {club.signup_cutoff_days}d before the lunch.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Questionnaire</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="questionnaireCloseDays">
            Closes (days after the lunch)
          </Label>
          <Input
            id="questionnaireCloseDays"
            name="questionnaireCloseDays"
            type="number"
            min={QUESTIONNAIRE_CLOSE_DAYS.min}
            max={QUESTIONNAIRE_CLOSE_DAYS.max}
            defaultValue={club.questionnaire_close_days ?? QUESTIONNAIRE_CLOSE_DAYS.default}
            className="w-24"
          />
          <p className="text-xs text-muted-foreground">
            Members can answer until the end of this day, counted from the
            lunch date. After that the answers are final. The day before it
            closes, members who have not answered get a reminder email.
            Changing it moves the deadline of every lunch.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Email copies</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="copiesEmail">Send copies and alerts to</Label>
          <Input
            id="copiesEmail"
            name="copiesEmail"
            type="email"
            defaultValue={club.copies_email ?? ""}
            className="max-w-sm"
          />
          <p className="text-xs text-muted-foreground">
            Gets one copy of every email sent to a group, with the names of
            those it went to, and an alert when an email cannot be delivered.
            Members&apos; replies go here too, so they can see this address.
            Sign-in codes are never copied. Leave empty for no copies.
          </p>
        </CardContent>
      </Card>

      <FormError message={state.error} />
      <Button type="submit" loading={pending}>
        Save settings
      </Button>
    </form>
  );
}
