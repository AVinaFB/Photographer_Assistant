require('dotenv').config();
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const db = require('../db');
const accounts = {
    photographers: ['anna@example.com', 'alex@example.com'],
    clients: ['maria@example.com', 'elena@example.com', 'ivan@example.com'],
    administrators: ['admin@example.com']
};
async function run() {
    if (process.env.NODE_ENV === 'production') throw new Error('Только для локальных тестов');
    const client = await db.connect();
    try {
        const result = await client.query('SELECT current_database() AS name');
        if (result.rows[0].name !== 'photographer_assistant_v2') throw new Error('Неверная база данных');
        const password = crypto.randomBytes(12).toString('base64url');
        const hash = await bcrypt.hash(password, 12);
        const updated = [];
        await client.query('BEGIN');
        for (const [table, emails] of Object.entries(accounts)) {
            // Изменяются только ранее созданные тестовые записи с заглушкой test_hash.
            const { rows } = await client.query(
                'UPDATE ' + table + ' SET password_hash = $1 WHERE email = ANY($2::text[]) AND password_hash = $3 RETURNING email',
                [hash, emails, 'test_hash']
            );
            updated.push(...rows.map(row => row.email));
        }
        await client.query('COMMIT');
        if (updated.length) console.log('Тестовые аккаунты:', updated.join(', '), '\nВременный пароль:', password);
        else console.log('Тестовых записей с test_hash нет. Пароли не изменялись.');
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
}
run().catch(err => { console.error(err.message); process.exitCode = 1; }).finally(() => db.end());
