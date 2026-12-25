// Implements the D1 methods the app uses on local SQLite, so tests run the actual migration SQL.
export function sqliteBinding(db) {
  function prepare(query, args = []) {
    return {
      bind: (...values) => prepare(query, values),
      first: async () => db.prepare(query).get(...args) ?? null,
      all: async () => ({ success: true, results: db.prepare(query).all(...args) }),
      raw: async () => {
        const statement = db.prepare(query);
        statement.setReturnArrays(true);
        return statement.all(...args);
      },
      run: () => ({ success: true, meta: db.prepare(query).run(...args) }),
    };
  }
  return {
    prepare,
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.run());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
