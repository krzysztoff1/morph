// Read-only access to one DuckDB file. The file is opened read-only, and external access (files,
// network, extensions) is switched off and locked, so a model-written query can only read the tables.
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";

export class QueryError extends Error {}

export type Result = { columns: string[]; rows: unknown[][]; ms: number; truncated: boolean };

const MAX_ROWS = 40000;
const TIMEOUT_MS = 8000;
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|DECIMAL|FLOAT|DOUBLE)/;

export class Database {
  private constructor(private instance: DuckDBInstance, readonly path: string) {}

  static async open(path: string): Promise<Database> {
    const instance = await DuckDBInstance.create(path, { access_mode: "READ_ONLY", threads: "4" });
    const connection = await instance.connect();
    await connection.run("SET enable_external_access = false");
    await connection.run("SET lock_configuration = true");
    connection.closeSync();
    return new Database(instance, path);
  }

  close() {
    try { (this.instance as any).closeSync?.(); } catch { /* already closed */ }
  }

  // `before` holds statements that the host builds itself (temporary views that narrow a table to a date
  // range). They live on this one connection only; the database file stays read-only.
  async query(sql: string, maxRows = MAX_ROWS, before: string[] = []): Promise<Result> {
    const text = String(sql ?? "").trim().replace(/;+\s*$/, "");
    if (!/^(select|with|from|values|summarize|describe)\b/i.test(text)) throw new QueryError("Only one read-only SELECT statement is allowed.");
    const started = performance.now();
    const connection = await this.instance.connect();
    const timer = setTimeout(() => connection.interrupt(), TIMEOUT_MS);
    try {
      for (const statement of before) await connection.run(statement);
      const extracted = await connection.extractStatements(text);
      if (extracted.count !== 1) throw new QueryError("Send exactly one statement per query.");
      const reader = await this.read(connection, `SELECT * FROM (${text}) AS q LIMIT ${maxRows + 1}`, text);
      const types = reader.columnTypes().map((type) => String(type));
      let rows = reader.getRowsJson() as unknown[][];
      const truncated = rows.length > maxRows;
      if (truncated) rows = rows.slice(0, maxRows);
      types.forEach((type, column) => {
        if (!NUMERIC.test(type)) return;
        for (const row of rows) if (typeof row[column] === "string") row[column] = Number(row[column]);
      });
      return { columns: reader.columnNames(), rows, ms: Math.round(performance.now() - started), truncated };
    } catch (error) {
      if (error instanceof QueryError) throw error;
      const message = String((error as Error)?.message ?? error);
      throw new QueryError(/INTERRUPT/i.test(message) ? `The query ran longer than ${TIMEOUT_MS / 1000} s. Aggregate more or filter earlier.` : message.slice(0, 600));
    } finally {
      clearTimeout(timer);
      connection.closeSync();
    }
  }

  // DESCRIBE and SUMMARIZE cannot sit in a subquery, so they run as written.
  private async read(connection: DuckDBConnection, wrapped: string, raw: string) {
    return connection.runAndReadAll(/^(summarize|describe)\b/i.test(raw) ? raw : wrapped);
  }
}
