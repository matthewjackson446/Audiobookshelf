-- Key/value settings, the same shape as the official server's settings table.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  createdAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updatedAt TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
