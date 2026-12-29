# Demo account

A public "Try the demo" login with made-up data, for people exploring the
app (for example, from a resume). It never sees real accounts' data: every
table and photo folder is private to its owner.

- Login: `demo.vivvy@example.com` / `try-vivvys-glimmers` (public on purpose;
  the database keeps visitors from changing it).
- Guardrails and the starter data: `migrations/20261228000000_demo_account.sql`.
- Nightly reset at 08:00 UTC (3 AM Eastern): pg_cron calls the `demo-reset`
  Edge Function, which deletes visitors' uploads and runs
  `public.demo_reset_rows()`.

## One-time setup, in this order

1. `create-demo-user.sql` (SQL editor): creates the demo user with
   `app_metadata.demo = true`.
2. `upload-seed-photos.sh`: signs in as the demo user and uploads
   `photos/*.jpg` to `vivvy-photos/<demo id>/seed/`. Run it before step 3,
   because the migration then protects that folder from the demo user.
3. Apply the migration, then run `select public.demo_reset_rows();` once to
   add the starter data.
4. Deploy `functions/demo-reset` (verify_jwt off: it checks its own secret)
   and run `schedule-nightly-reset.sql`, which generates the secret in
   Vault and schedules the job. The function checks the secret through
   `public.demo_reset_secret_ok()`.

Photo credits: `photos/CREDITS.md`.
