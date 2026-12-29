const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const router = express.Router();

const TABS = ['profile', 'categories', 'gallery', 'security'];
const text = value => typeof value === 'string' ? value.trim() : '';
const secret = value => typeof value === 'string' ? value : '';
const validId = value => /^\d{1,10}$/.test(String(value))
    && Number(value) > 0 && Number(value) <= 2147483647;
const passwordSize = value => Buffer.byteLength(value, 'utf8') <= 72;

function redirectWith(req, res, tab, type, message, extra = {}) {
    req.session.settingsFlash = { tab, type, message, values: extra.values || null };
    const query = new URLSearchParams({ tab });
    if (extra.edit) query.set('edit', String(extra.edit));
    if (extra.create) query.set('new', '1');
    return res.redirect('/settings?' + query.toString());
}

router.get('/', async (req, res, next) => {
    try {
        const id = req.session.user.id;
        const tab = TABS.includes(req.query.tab) ? req.query.tab : 'profile';
        const [{ rows: profiles }, { rows: categories }] = await Promise.all([
            db.query('SELECT first_name, last_name, email, phone FROM photographers WHERE photographer_id = $1', [id]),
            db.query(`
                SELECT c.category_id, c.name, c.description, c.duration_hours, c.price,
                       COUNT(o.order_id)::int AS order_count
                FROM categories c
                LEFT JOIN orders o ON o.category_id = c.category_id
                WHERE c.photographer_id = $1
                GROUP BY c.category_id
                ORDER BY c.name, c.category_id
            `, [id])
        ]);
        if (!profiles.length) {
            req.session.destroy(() => res.redirect('/login'));
            return;
        }
        const flash = req.session.settingsFlash?.tab === tab ? req.session.settingsFlash : null;
        delete req.session.settingsFlash;
        const editing = tab === 'categories' && validId(req.query.edit)
            ? categories.find(c => c.category_id === Number(req.query.edit)) || null : null;
        const creating = tab === 'categories' && req.query.new === '1' && !editing;
        res.render('settings', {
            active: 'settings', tab, profile: profiles[0], categories,
            editing, creating, flash
        });
    } catch (err) { next(err); }
});

router.post('/profile', async (req, res, next) => {
    const id = req.session.user.id;
    const values = {
        first_name: text(req.body.firstName),
        last_name: text(req.body.lastName),
        email: text(req.body.email).toLowerCase(),
        phone: text(req.body.phone)
    };
    const fail = message => redirectWith(req, res, 'profile', 'error', message, { values });
    if (!values.first_name || !values.last_name || values.first_name.length > 100 || values.last_name.length > 100)
        return fail('Укажите имя и фамилию (до 100 символов).');
    if (values.email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
        return fail('Укажите корректную электронную почту.');
    if (values.phone.length > 20) return fail('Телефон должен содержать не более 20 символов.');
    try {
        const { rows } = await db.query(
            'SELECT email, password_hash FROM photographers WHERE photographer_id = $1', [id]);
        const account = rows[0];
        if (!account) return fail('Профиль не найден.');
        if (account.email !== values.email) {
            const current = secret(req.body.currentPassword);
            if (!current || !passwordSize(current) || !await bcrypt.compare(current, account.password_hash))
                return fail('Чтобы изменить электронную почту, введите правильный текущий пароль.');
        }
        const result = await db.query(`
            UPDATE photographers
            SET first_name = $1, last_name = $2, email = $3, phone = $4
            WHERE photographer_id = $5 AND password_hash = $6 AND email = $7
            RETURNING first_name, last_name, email
        `, [values.first_name, values.last_name, values.email, values.phone || null, id, account.password_hash, account.email]);
        if (!result.rowCount) return fail('Данные профиля изменились. Повторите попытку.');
        const updated = result.rows[0];
        req.session.user = {
            ...req.session.user,
            firstName: updated.first_name, lastName: updated.last_name, email: updated.email
        };
        return redirectWith(req, res, 'profile', 'success', 'Личные данные сохранены.');
    } catch (err) {
        if (err.code === '23505') return fail('Эта электронная почта уже используется другим фотографом.');
        next(err);
    }
});

router.post('/password', async (req, res, next) => {
    const id = req.session.user.id;
    const current = secret(req.body.currentPassword);
    const password = secret(req.body.newPassword);
    const confirmation = secret(req.body.confirmPassword);
    const fail = message => redirectWith(req, res, 'security', 'error', message);
    if (!current || !passwordSize(current)) return fail('Укажите текущий пароль.');
    if (password.length < 8 || !passwordSize(password)) return fail('Новый пароль: от 8 символов, не более 72 байт.');
    if (password !== confirmation) return fail('Новые пароли не совпадают.');
    if (password === current) return fail('Новый пароль должен отличаться от текущего.');
    try {
        const { rows } = await db.query(
            'SELECT password_hash FROM photographers WHERE photographer_id = $1', [id]);
        if (!rows[0] || !await bcrypt.compare(current, rows[0].password_hash))
            return fail('Текущий пароль неверен.');
        const hash = await bcrypt.hash(password, 12);
        const result = await db.query(
            'UPDATE photographers SET password_hash = $1 WHERE photographer_id = $2 AND password_hash = $3',
            [hash, id, rows[0].password_hash]);
        if (!result.rowCount) return fail('Пароль уже изменён. Повторите попытку.');
        // После смены пароля обновляем идентификатор текущей сессии.
        const user = req.session.user;
        await new Promise((resolve, reject) => req.session.regenerate(err => err ? reject(err) : resolve()));
        req.session.user = user;
        return redirectWith(req, res, 'security', 'success', 'Пароль изменён.');
    } catch (err) { next(err); }
});

function categoryInput(body) {
    const values = {
        name: text(body.name),
        description: text(body.description),
        duration_hours: text(body.durationHours).replace(',', '.'),
        price: text(body.price).replace(',', '.')
    };
    let error = '';
    if (!values.name || values.name.length > 100) error = 'Введите название категории (до 100 символов).';
    else if (values.description.length > 5000) error = 'Описание не должно превышать 5000 символов.';
    else if (!/^\d{1,3}(\.\d{1,2})?$/.test(values.duration_hours) || Number(values.duration_hours) <= 0)
        error = 'Продолжительность должна быть больше нуля и не более 999,99 часа.';
    else if (!/^\d{1,10}(\.\d{1,2})?$/.test(values.price)) error = 'Введите неотрицательную стоимость (до двух знаков после запятой).';
    return { values, error };
}

router.post('/categories/create', async (req, res, next) => {
    const { values, error } = categoryInput(req.body);
    const fail = message => redirectWith(req, res, 'categories', 'error', message, { create: true, values });
    if (error) return fail(error);
    try {
        await db.query(
            'INSERT INTO categories (photographer_id, name, description, duration_hours, price) VALUES ($1,$2,$3,$4,$5)',
            [req.session.user.id, values.name, values.description || null, values.duration_hours, values.price]);
        return redirectWith(req, res, 'categories', 'success', 'Категория создана.');
    } catch (err) {
        if (err.code === '23505') return fail('Категория с таким названием уже существует.');
        next(err);
    }
});

router.post('/categories/:id/edit', async (req, res, next) => {
    if (!validId(req.params.id)) return redirectWith(req, res, 'categories', 'error', 'Категория не найдена.');
    const { values, error } = categoryInput(req.body);
    const fail = message => redirectWith(req, res, 'categories', 'error', message, { edit: req.params.id, values });
    if (error) return fail(error);
    try {
        const result = await db.query(`
            UPDATE categories SET name = $1, description = $2, duration_hours = $3, price = $4
            WHERE category_id = $5 AND photographer_id = $6
        `, [values.name, values.description || null, values.duration_hours, values.price, req.params.id, req.session.user.id]);
        if (!result.rowCount) return redirectWith(req, res, 'categories', 'error', 'Категория не найдена.');
        return redirectWith(req, res, 'categories', 'success', 'Категория изменена.');
    } catch (err) {
        if (err.code === '23505') return fail('Категория с таким названием уже существует.');
        next(err);
    }
});

router.post('/categories/:id/delete', async (req, res, next) => {
    if (!validId(req.params.id)) return redirectWith(req, res, 'categories', 'error', 'Категория не найдена.');
    try {
        // FK заказа дополнительно защищает от удаления используемой категории.
        const result = await db.query(
            'DELETE FROM categories WHERE category_id = $1 AND photographer_id = $2',
            [req.params.id, req.session.user.id]);
        if (!result.rowCount) return redirectWith(req, res, 'categories', 'error', 'Категория не найдена.');
        return redirectWith(req, res, 'categories', 'success', 'Категория удалена.');
    } catch (err) {
        if (err.code === '23503')
            return redirectWith(req, res, 'categories', 'error', 'Нельзя удалить категорию, связанную с заказами.');
        next(err);
    }
});

module.exports = router;
