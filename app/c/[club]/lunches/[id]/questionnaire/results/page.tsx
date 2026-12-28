import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ClipboardListIcon } from "lucide-react";
import { getClubContext } from "@/lib/club-context";
import { createClient } from "@/lib/supabase/server";
import { fmtDate, fmtDateShort } from "@/lib/format";
import {
  average,
  choiceQuestions,
  fmtScore,
  hasQuestionnaire,
  mayAnswer,
  questionnaireFor,
  questionnaireLastDay,
  questionnairePath,
  questionnaireState,
  ratingQuestions,
  scaleMax,
  summarize,
  tallyChoice,
  weightedScore,
} from "@/lib/questionnaire";
import type {
  Lunch,
  Membership,
  QuestionnaireResponse,
  Signup,
} from "@/lib/types";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ChoicePie } from "@/components/choice-pie";

export const metadata: Metadata = { title: "Questionnaire answers" };

/** No names or times: the page shows totals and unattributed comments only. */
type ResponseRow = Pick<QuestionnaireResponse, "membership_id" | "answers">;

type SignupRow = Pick<Signup, "membership_id" | "status" | "attended"> & {
  memberships: Pick<Membership, "full_name"> | null;
};

export default async function QuestionnaireResultsPage({
  params,
}: {
  params: Promise<{ club: string; id: string }>;
}) {
  const { club: slug, id } = await params;
  const ctx = await getClubContext(slug);
  if (!ctx.isCommittee) notFound();
  const supabase = await createClient();

  const { data: lunchData } = await supabase
    .from("lunches")
    .select("*, venues(name)")
    .eq("id", id)
    .eq("club_id", ctx.club.id)
    .maybeSingle();
  if (!lunchData) notFound();
  const lunch = lunchData as Lunch & { venues: { name: string } | null };
  const lunchHref = `/c/${slug}/lunches/${lunch.id}`;

  const header = (
    <PageHeader
      kicker="Questionnaire answers"
      title={lunch.title}
      description={[lunch.venues?.name, fmtDate(lunch.lunch_date)]
        .filter(Boolean)
        .join(" · ")}
    >
      <Button variant="outline" render={<Link href={lunchHref} />}>
        Back to the lunch
      </Button>
      {hasQuestionnaire(lunch) ? (
        <Button
          variant="outline"
          render={<Link href={questionnairePath(slug, lunch.id)} />}
        >
          Open the questionnaire
        </Button>
      ) : null}
    </PageHeader>
  );

  const [form, { data: responseData }, { data: signupData }] = await Promise.all([
    questionnaireFor(supabase, lunch),
    supabase
      .from("questionnaire_responses")
      .select("membership_id, answers")
      .eq("lunch_id", lunch.id)
      // Random ids, so the order of the comments doesn't show who wrote last.
      .order("id"),
    supabase
      .from("signups")
      .select("membership_id, status, attended, memberships(full_name)")
      .eq("lunch_id", lunch.id)
      .eq("status", "confirmed"),
  ]);
  const responses = (responseData ?? []) as ResponseRow[];

  if (!form || (!hasQuestionnaire(lunch) && responses.length === 0)) {
    return (
      <div className="space-y-8">
        {header}
        <EmptyState
          icon={ClipboardListIcon}
          title="There is no questionnaire for this lunch."
          description={
            form ? "Turn it on in Edit details to ask the members who were there." : undefined
          }
        />
      </div>
    );
  }

  const eligible = ((signupData ?? []) as unknown as SignupRow[]).filter(mayAnswer);
  const answered = new Set(responses.map((r) => r.membership_id));
  // Ratings from before the app have no members, comments or choices.
  const imported =
    responses.length > 0 && responses.every((r) => r.membership_id == null);
  const waiting = (imported ? [] : eligible)
    .filter((s) => !answered.has(s.membership_id))
    .map((s) => s.memberships?.full_name ?? "Unknown")
    .sort((a, b) => a.localeCompare(b));

  const ratings = ratingQuestions(form.questions);
  const choices = imported ? [] : choiceQuestions(form.questions);
  const texts = imported ? [] : form.questions.filter((q) => q.type === "text");
  const comments = texts
    .map((q) => ({
      question: q,
      entries: responses.flatMap((r) =>
        r.answers[q.key] ? [String(r.answers[q.key])] : []
      ),
    }))
    .filter((c) => c.entries.length > 0);
  const max = scaleMax(form.questions);
  const scores = responses
    .map((r) => weightedScore(form.questions, r.answers))
    .filter((s): s is number => s != null);
  const overall = average(scores);
  const weighted = ratings.some((q) => q.weight != null);
  const summary = summarize(form.questions, responses);
  const tallies = choices.map((q) =>
    tallyChoice(q, responses.map((r) => r.answers))
  );

  const closeDays = ctx.club.questionnaire_close_days;
  const state = questionnaireState(lunch, closeDays, ctx.club.timezone);
  const lastDay = fmtDateShort(
    questionnaireLastDay(lunch, closeDays, ctx.club.timezone)
  );

  return (
    <div className="space-y-8">
      {header}

      {imported ? (
        <p className="text-sm text-muted-foreground">
          From the club&apos;s ratings sheet, from before the app.
        </p>
      ) : hasQuestionnaire(lunch) ? (
        <p className="text-sm text-muted-foreground">
          {state === "closed"
            ? `Closed at the end of ${lastDay}. These results are final.`
            : `Members can answer until the end of ${lastDay}.`}
        </p>
      ) : null}

      <section className="grid gap-4 sm:grid-cols-2">
        <Card className="gap-1 p-5">
          <p className="text-sm text-muted-foreground">
            Overall score{weighted ? ", weighted" : ""}
          </p>
          {overall == null ? (
            <p className="text-lg text-muted-foreground">No answers yet</p>
          ) : (
            <p className="font-heading text-4xl text-foreground tabular-nums">
              {fmtScore(overall)}
              {max != null ? (
                <span className="ml-1.5 text-base text-muted-foreground">
                  out of {max}
                </span>
              ) : null}
            </p>
          )}
        </Card>
        <Card className="gap-1 p-5">
          <p className="text-sm text-muted-foreground">Answered</p>
          <p className="font-heading text-4xl text-foreground tabular-nums">
            {responses.length}
            {imported ? null : (
              <span className="ml-1.5 text-base text-muted-foreground">
                of {eligible.length} who had a seat
              </span>
            )}
          </p>
        </Card>
      </section>

      {tallies.map((t) => (
        <Card key={t.question.key}>
          <CardHeader>
            <CardTitle>{t.question.label}</CardTitle>
            <p className="text-sm text-muted-foreground">
              Asked beside the rating; not part of the score.
            </p>
          </CardHeader>
          <CardContent>
            <ChoicePie tally={t} />
          </CardContent>
        </Card>
      ))}

      {summary.length > 0 ? (
        <section className="grid gap-4 md:grid-cols-2">
          {summary.map((s) => (
            <Card key={s.question.key}>
              <CardHeader>
                <CardTitle className="flex items-baseline justify-between gap-3">
                  <span>
                    {s.question.label}
                    {s.question.weight != null ? (
                      <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                        ({s.question.weight}%)
                      </span>
                    ) : null}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {fmtScore(s.average)}
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2">
                  {s.options.map(({ option, count }) => (
                    <li
                      key={option.value}
                      className="grid grid-cols-[minmax(0,10rem)_1fr_1.5rem] items-center gap-3 text-sm"
                      title={`${option.label}: ${count} of ${s.answered}`}
                    >
                      <span className="truncate text-muted-foreground">
                        {option.value}. {option.label}
                      </span>
                      <span className="h-2 rounded-full bg-muted">
                        <span
                          className="block h-2 rounded-full bg-primary"
                          style={{
                            width: s.answered
                              ? `${(count / s.answered) * 100}%`
                              : 0,
                          }}
                        />
                      </span>
                      <span className="text-right text-foreground tabular-nums">
                        {count}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}

      {texts.length > 0 ? (
        <section className="space-y-4">
          <h2 className="text-h2 text-foreground">Comments</h2>
          {comments.length === 0 ? (
            <p className="text-sm text-muted-foreground">No comments yet.</p>
          ) : (
            comments.map(({ question, entries }) => (
              <div key={question.key} className="space-y-3">
                {texts.length > 1 ? (
                  <p className="text-sm text-muted-foreground">{question.label}</p>
                ) : null}
                <ul className="space-y-3">
                  {entries.map((entry, i) => (
                    <li key={i}>
                      <Card className="p-5">
                        <p className="text-sm whitespace-pre-line text-foreground/90">
                          {entry}
                        </p>
                      </Card>
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      ) : null}

      {waiting.length > 0 ? (
        <section className="space-y-2">
          <h2 className="text-h2 text-foreground">
            Not answered yet ({waiting.length})
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            {waiting.join(", ")}
          </p>
        </section>
      ) : null}
    </div>
  );
}
