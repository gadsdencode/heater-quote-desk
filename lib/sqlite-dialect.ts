import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
} from "kysely";

function statementReturnsRows(
  stmt: ReturnType<DatabaseSync["prepare"]>,
  sql: string,
): boolean {
  const maybeColumns = (stmt as unknown as { columns?: () => unknown[] }).columns;
  if (typeof maybeColumns === "function") {
    return maybeColumns.call(stmt).length > 0;
  }
  return (
    /^\s*(?:select|pragma|with|explain)\b/i.test(sql) || /\breturning\b/i.test(sql)
  );
}

/**
 * Kysely dialect for Node 22 built-in `node:sqlite` (`DatabaseSync`),
 * compatible with Node 22.14.0 where `StatementSync.columns()` is unavailable.
 */
export class CompatNodeSqliteDialect implements Dialect {
  constructor(private readonly database: DatabaseSync) {}

  createAdapter() {
    return new SqliteAdapter();
  }

  createIntrospector(db: Kysely<unknown>) {
    return new SqliteIntrospector(db);
  }

  createQueryCompiler() {
    return new SqliteQueryCompiler();
  }

  createDriver(): Driver {
    const db = this.database;
    let queue = Promise.resolve();
    const releaseMap = new WeakMap<DatabaseConnection, () => void>();

    const connection: DatabaseConnection = {
      async executeQuery<R>(compiledQuery: CompiledQuery): Promise<QueryResult<R>> {
        const { sql, parameters } = compiledQuery;
        const stmt = db.prepare(sql);
        const bound = parameters.map((p) => {
          if (p instanceof Date) return p.toISOString();
          if (typeof p === "boolean") return p ? 1 : 0;
          return p as SQLInputValue;
        });

        if (statementReturnsRows(stmt, sql)) {
          const rows = stmt.all(...bound) as R[];
          return { rows };
        }

        const { changes, lastInsertRowid } = stmt.run(...bound);
        return {
          rows: [],
          numAffectedRows: BigInt(changes),
          insertId:
            typeof lastInsertRowid === "bigint"
              ? lastInsertRowid
              : BigInt(lastInsertRowid),
        };
      },
      async *streamQuery<R>(): AsyncIterableIterator<QueryResult<R>> {
        throw new Error("Streaming query is not supported by node:sqlite driver.");
      },
    };

    return {
      async init() {},
      async acquireConnection(): Promise<DatabaseConnection> {
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        releaseMap.set(connection, release);
        return connection;
      },
      async beginTransaction(conn: DatabaseConnection) {
        await conn.executeQuery(CompiledQuery.raw("BEGIN IMMEDIATE"));
      },
      async commitTransaction(conn: DatabaseConnection) {
        await conn.executeQuery(CompiledQuery.raw("COMMIT"));
      },
      async rollbackTransaction(conn: DatabaseConnection) {
        await conn.executeQuery(CompiledQuery.raw("ROLLBACK"));
      },
      async releaseConnection(conn: DatabaseConnection) {
        const release = releaseMap.get(conn);
        releaseMap.delete(conn);
        release?.();
      },
      async destroy() {
        // Lifecycle owned by caller so shared SQLite handles stay open.
      },
    };
  }
}
