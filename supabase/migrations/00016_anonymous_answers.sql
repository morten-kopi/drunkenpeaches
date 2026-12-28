-- =============================================================================
-- Questionnaire answers without a member
--
-- Ratings collected before the app are totals: how many members picked each
-- option, not who. They are stored as answers with no member, so they count
-- in the scores and rankings like any others. The app itself still always
-- records the member (submit_questionnaire).
-- =============================================================================

-- The unique (lunch_id, membership_id) still allows one answer per member;
-- answers without a member don't collide with each other. The select policy
-- shows them to the committee only.
alter table questionnaire_responses alter column membership_id drop not null;

comment on column questionnaire_responses.membership_id is
  'Who answered. Null for ratings from before the app, where only totals are known: one such row is not one member''s combination of ratings.';
