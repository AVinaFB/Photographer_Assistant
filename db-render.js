const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

// Создаем объект с методом query, который ожидает ваш сервер
module.exports = {
  query: (text, params) => pool.query(text, params),
  pool: pool // на всякий случай
};