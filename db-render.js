const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL;

console.log('DATABASE_URL задана:', Boolean(databaseUrl));

if (!databaseUrl) {
  throw new Error('На хостинге не задана переменная DATABASE_URL');
}

const pool = new Pool({
  connectionString: databaseUrl,
  ssl: {
    rejectUnauthorized: false
  }
});

module.exports = {
  query: (text, params) => pool.query(text, params)
};