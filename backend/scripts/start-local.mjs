// Explicit single-process mode. PostgreSQL data remains in its own database.
delete process.env.DATABASE_URL
await import('../src/index.js')
