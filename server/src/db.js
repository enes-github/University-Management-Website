import sql from 'mssql';

const config = {
  server: process.env.DB_SERVER ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 1433),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
  pool: { max: 10, min: 1, idleTimeoutMillis: 30000 }, // keep one connection open between requests
};

let poolPromise;

export function getPool() {
  poolPromise ??= new sql.ConnectionPool(config).connect().catch((err) => {
    poolPromise = undefined; // allow a retry on the next request
    throw err;
  });
  return poolPromise;
}

/**
 * Runs a parameterized query and returns its rows.
 *   query('SELECT * FROM Users WHERE UserId = @id', { id: 5 })
 * Pass a transaction as `executor` to run the query inside it.
 */
export async function query(text, params = {}, executor) {
  const request = (executor ?? (await getPool())).request();
  for (const [name, value] of Object.entries(params)) request.input(name, value);
  const result = await request.query(text);
  return result.recordset ?? [];
}

export async function withTransaction(work) {
  const tx = new sql.Transaction(await getPool());
  await tx.begin();
  try {
    const result = await work(tx);
    await tx.commit();
    return result;
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

export async function closePool() {
  if (poolPromise) await (await poolPromise).close();
  poolPromise = undefined;
}
