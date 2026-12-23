CREATE TABLE IF NOT EXISTS request_limits (
  bucket text PRIMARY KEY,
  hits integer NOT NULL,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS request_limits_expiry_idx ON request_limits (expires_at);
