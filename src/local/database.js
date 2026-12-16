// On-device app database (the phone's counterpart of src/database.py / data/app.sqlite3).
// Credentials are not stored here: they live in Keystore-backed secure storage (secrets.js).
//
// Handlers talk to a small adapter: run(sql, params) -> { changes }, query(sql, params) -> rows.
// On Android it wraps @capacitor-community/sqlite; tests swap in sql.js via setDatabaseFactory().

const DATABASE_NAME = "supperrun";

// Keep the saved_recipes and preferences tables in sync with SCHEMA in src/database.py.
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS saved_recipes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    source_recipe_id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    ingredients_json TEXT NOT NULL,
    instructions_json TEXT NOT NULL,
    saved_at TEXT NOT NULL,
    servings TEXT NOT NULL DEFAULT '',
    UNIQUE(source, source_recipe_id)
  )`,
  // Non-secret app preferences (JSON values), e.g. the chosen store.
  "CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

async function openCapacitorDatabase() {
  const { CapacitorSQLite, SQLiteConnection } = await import("@capacitor-community/sqlite");
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  await sqlite.checkConnectionsConsistency();
  const { result: isOpen } = await sqlite.isConnection(DATABASE_NAME, false);
  const connection = isOpen
    ? await sqlite.retrieveConnection(DATABASE_NAME, false)
    : await sqlite.createConnection(DATABASE_NAME, false, "no-encryption", 1, false);
  await connection.open();
  return {
    async run(sql, params = []) {
      const result = await connection.run(sql, params, false);
      return { changes: result.changes?.changes ?? 0 };
    },
    async query(sql, params = []) {
      return (await connection.query(sql, params)).values ?? [];
    },
  };
}

let databaseFactory = openCapacitorDatabase;
let databasePromise = null;

export function setDatabaseFactory(factory) {
  databaseFactory = factory;
  databasePromise = null;
}

export function getDatabase() {
  if (!databasePromise) {
    const opening = (async () => {
      const database = await databaseFactory();
      for (const statement of SCHEMA) await database.run(statement);
      return database;
    })();
    // A failed open (e.g. plugin missing) should be retried on the next request.
    opening.catch(() => {
      if (databasePromise === opening) databasePromise = null;
    });
    databasePromise = opening;
  }
  return databasePromise;
}
