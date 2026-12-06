-- The shared Google calendar (src/calendar-sync.ts): what was last sent for each event, so only changes
-- go to Google, and events whose bookings are all gone can be removed.
CREATE TABLE gcal_events (
  id   TEXT PRIMARY KEY, -- the Google event ID, "prenota" + date + time
  hash TEXT NOT NULL     -- SHA-256 of the event as last sent
);
