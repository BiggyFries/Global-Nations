export const FRIEND_MESSAGE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS friend_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_code TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  payload TEXT NOT NULL
)`;

export const FRIEND_MESSAGE_INDEX_SQL = `CREATE INDEX IF NOT EXISTS idx_friend_messages_room_id
ON friend_messages(room_code, id)`;
