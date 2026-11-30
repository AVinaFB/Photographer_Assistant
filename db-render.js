const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error('DATABASE_URL не задана');
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: {
    rejectUnauthorized: false
  },
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('Ошибка пула PostgreSQL:', {
    message: err.message,
    code: err.code
  });
});

pool.query('SELECT 1')
  .then(() => console.log('PostgreSQL connection OK'))
  .catch((err) => {
    console.error('PostgreSQL connection FAILED:', {
      message: err.message,
      code: err.code
    });
  });

module.exports = {
  query: (text, params) => pool.query(text, params)
};