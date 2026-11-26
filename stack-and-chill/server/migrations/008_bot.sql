-- A single labelled community bot (an automated assistant). Like a simulated account it has no e-mail or password, but real people can follow and message it.
ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0,1));
