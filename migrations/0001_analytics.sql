CREATE TABLE IF NOT EXISTS visitors (
  vid TEXT PRIMARY KEY,
  first_seen TEXT NOT NULL,
  first_date TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  last_date TEXT NOT NULL,
  last_group TEXT,
  device TEXT,
  theme TEXT,
  visits INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS daily_visitors (
  day TEXT NOT NULL,
  vid TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, vid)
);

CREATE TABLE IF NOT EXISTS daily_routes (
  day TEXT NOT NULL,
  route TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (day, route)
);

CREATE INDEX IF NOT EXISTS idx_visitors_last_seen ON visitors(last_seen);
CREATE INDEX IF NOT EXISTS idx_visitors_first_date ON visitors(first_date);
CREATE INDEX IF NOT EXISTS idx_daily_visitors_day ON daily_visitors(day);
