-- =============================================================================
-- Copies of the club's emails
--
-- One address per club, set in Settings, that follows the club's emails: it
-- gets one copy of every email sent to a group, an alert when an email can't
-- be delivered, and members' replies. Null = nobody. The existing clubs
-- policies and grants cover it: admins change it, members can read it, and
-- they see it anyway as the reply address.
-- =============================================================================

alter table clubs add column copies_email text
  check (copies_email is null or btrim(copies_email) <> '');

comment on column clubs.copies_email is
  'Gets one copy of every group email, delivery alerts and members'' replies. Null = nobody.';
