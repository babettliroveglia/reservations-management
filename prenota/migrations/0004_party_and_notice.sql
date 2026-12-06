-- Settings from the December 2026 review: at most 10 people per online booking, 14 guests per start
-- time, and same-day bookings until one hour before the start. Staff can change all three in the admin.
INSERT INTO settings (key, value) VALUES ('max_party', '10'), ('notice_minutes', '60'), ('slot_capacity', '14')
  ON CONFLICT(key) DO UPDATE SET value = excluded.value;
