-- Apply to the existing production database BEFORE deploying the email update.
-- Non-destructive; historic bookings keep their original contact and no email is sent retroactively.
BEGIN;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS email varchar(254);
CREATE INDEX IF NOT EXISTS bookings_email_idx ON bookings(lower(email));
CREATE TABLE IF NOT EXISTS email_notifications (
  id varchar(32) PRIMARY KEY,
  booking_id integer NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  event varchar(12) NOT NULL CHECK (event IN ('submitted','confirmed','cancelled','rejected','pending')),
  recipient varchar(254) NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  state varchar(12) NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','accepted','failed','uncertain','superseded')),
  attempts integer NOT NULL DEFAULT 0,
  provider_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  accepted_at timestamptz
);
CREATE INDEX IF NOT EXISTS email_notifications_booking_idx ON email_notifications(booking_id,created_at DESC);
COMMIT;
