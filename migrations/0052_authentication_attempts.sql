CREATE TABLE authentication_attempts (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('send-code', 'verify-code')),
  network_key TEXT NOT NULL,
  recipient_key TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX authentication_attempts_network_idx
  ON authentication_attempts (action, network_key, attempted_at);
CREATE INDEX authentication_attempts_attempted_at_idx
  ON authentication_attempts (attempted_at);
