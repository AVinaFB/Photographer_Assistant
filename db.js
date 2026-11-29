const { Pool } = require('pg');

// Настройки подключения к вашей базе
const pool = new Pool({
  user: 'postgres',             // ваш пользователь
  host: 'localhost',
  database: 'photo_studio',     // имя вашей базы
  password: '39k02l30fl',       // ВАЖНО: замените на ваш пароль от postgres!
  port: 5432,
});

// Проверка подключения
pool.connect((err, client, release) => {
  if (err) {
    return console.error('Ошибка подключения к БД:', err.stack);
  }
  console.log('✅ Успешное подключение к базе данных photo_studio!');
  release();
});

module.exports = pool;