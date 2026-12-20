CREATE TABLE IF NOT EXISTS syncreel_rooms (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  expires_at BIGINT UNSIGNED NOT NULL,
  checkpoint JSON NOT NULL,
  INDEX room_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
