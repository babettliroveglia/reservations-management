-- Guides: who leads visits, in which languages, and when they're free (src/guides.ts). Each free guide
-- can lead one visit per start time, in one language; settings.slot_capacity is now the places per visit.

CREATE TABLE staff (
  email      TEXT PRIMARY KEY,                   -- their Cloudflare Access login
  name       TEXT NOT NULL DEFAULT '',
  languages  TEXT NOT NULL DEFAULT '',           -- languages they lead visits in, e.g. 'it,en'
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

-- Their usual week: the start times they're free on each weekday (1 = Monday … 7 = Sunday).
CREATE TABLE staff_weekly (
  email   TEXT NOT NULL REFERENCES staff(email),
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  time    TEXT NOT NULL,
  PRIMARY KEY (email, weekday, time)
);

-- Changes to the usual week on one date: free or not, at one start time or (time '') all day.
CREATE TABLE staff_exceptions (
  email     TEXT NOT NULL REFERENCES staff(email),
  date      TEXT NOT NULL,
  time      TEXT NOT NULL DEFAULT '',
  available INTEGER NOT NULL CHECK (available IN (0, 1)),
  note      TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (email, date, time)
);

-- The language of the visit a booking is for. Bookings made before this are in Italian.
ALTER TABLE bookings ADD COLUMN language TEXT NOT NULL DEFAULT 'it';
