const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const router = express.Router();

const roles = Object.freeze({
    photographer: { table: 'photographers', id: 'photographer_id', home: '/dashboard' },
    client: { table: 'clients', id: 'client_id', home: '/client/galleries' },
    admin: { table: 'administrators', id: 'administrator_id', home: '/admin' }
});
const getRole = role => Object.hasOwn(roles, role) ? roles[role] : null;
const homeFor = role => getRole(role)?.home || '/login';
const destination = (req,role) => {
    const url=req.session.galleryReturnTo;
    return role==='client' && typeof url==='string' && /^\/client\/galleries\/[1-9]\d{0,9}$/.test(url) ? url : homeFor(role);
};
const clean = value => typeof value === 'string' ? value.trim() : '';

function beginSession(req, account, role) {
    return new Promise((resolve, reject) => {
        req.session.regenerate(err => {
            if (err) return reject(err);
            req.session.user = {
                id: account.id,
                firstName: account.first_name,
                lastName: account.last_name,
                email: account.email,
                role
            };
            req.session.save(err => err ? reject(err) : resolve());
        });
    });
}

// Локальное ограничение частоты запросов входа/регистрации.
const attempts = new Map();
const timer = setInterval(() => {
    for (const [key, val] of attempts) if (val.until <= Date.now()) attempts.delete(key);
}, 60_000);
timer.unref();
function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip;
    let entry = attempts.get(key);
    if (!entry || entry.until <= now) {
        entry = { count: 0, until: now + 60_000 };
        attempts.set(key, entry);
    }
    if (++entry.count > 15) {
        res.set('Retry-After', '60');
        return res.status(429).render('message-v2', {
            title: 'Слишком много попыток',
            message: 'Подождите минуту и повторите действие.',
            backUrl: '/login'
        });
    }
    next();
}

const validGalleryId = value => /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647;
router.get('/gallery-login/:id', (req, res) => {
    if (!validGalleryId(req.params.id)) return res.sendStatus(404);
    res.set('Cache-Control', 'no-store');
    res.render('gallery-login', { galleryId: req.params.id, error: '', email: '' });
});
router.post('/gallery-login/:id', rateLimit, async (req, res, next) => {
    const galleryId = req.params.id;
    if (!validGalleryId(galleryId)) return res.sendStatus(404);
    const email = clean(req.body.email).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    res.set('Cache-Control', 'no-store');
    const fail = () => res.status(401).render('gallery-login', {
        galleryId, email, error: 'Неверная почта или пароль клиента. Введите данные клиентского аккаунта.'
    });
    if (!email || email.length > 255 || !password || Buffer.byteLength(password, 'utf8') > 72) return fail();
    try {
        const { rows: [account] } = await db.query(
            'SELECT client_id AS id, first_name, last_name, email, password_hash FROM clients WHERE email = $1', [email]);
        if (!account || !await bcrypt.compare(password, account.password_hash)) return fail();
        await beginSession(req, account, 'client');
        res.redirect('/client/galleries/' + galleryId);
    } catch (err) { next(err); }
});
const complaintId = req => {
    const value = req.query.complaint;
    return typeof value === 'string' && validGalleryId(value) ? value : '';
};
const complaintTarget = id => '/p/' + id + '/complaint';
router.get('/login', (req, res) => {
    const complaint = complaintId(req);
    if (complaint && req.session.user?.role === 'client') return res.redirect(complaintTarget(complaint));
    if (!complaint && req.session.user) return res.redirect(homeFor(req.session.user.role));
    res.render('login', { error: '', email: '', chooseRole: false, complaint });
});

router.post('/login', rateLimit, async (req, res, next) => {
    const email = clean(req.body.email).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const complaint = complaintId(req);
    const role = complaint ? 'client' : clean(req.body.role);
    const fail = (error, chooseRole = false, code = 400) =>
        res.status(code).render('login', { error, email, chooseRole: complaint ? false : chooseRole, complaint });
    if (!email || email.length > 255 || !password || Buffer.byteLength(password, 'utf8') > 72) {
        return fail('Проверьте электронную почту и пароль.');
    }
    if (role && !getRole(role)) return fail('Выберите допустимый тип аккаунта.', true);
    try {
        // Если почта присутствует в нескольких ролях, проверяем каждую.
        // Пароль открытым текстом и старые test_hash не принимаются.
        const candidates = role ? [role] : Object.keys(roles);
        const matches = [];
        for (const selectedRole of candidates) {
            const spec = roles[selectedRole];
            const { rows } = await db.query(
                'SELECT ' + spec.id + ' AS id, first_name, last_name, email, password_hash FROM ' +
                spec.table + ' WHERE email = $1', [email]
            );
            const account = rows[0];
            if (account && /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(account.password_hash)
                && await bcrypt.compare(password, account.password_hash)) {
                matches.push({ account, role: selectedRole });
            }
        }
        if (matches.length === 0) return fail(complaint ? 'Неверная почта или пароль клиента. Войдите в аккаунт клиента.' : 'Неверная электронная почта или пароль.', !!role, 401);
        if (matches.length > 1) return fail('Выберите тип аккаунта и повторите ввод пароля.', true);
        const target = complaint ? complaintTarget(complaint) : destination(req,matches[0].role);
        await beginSession(req, matches[0].account, matches[0].role);
        return res.redirect(target);
    } catch (err) { next(err); }
});

router.get('/register', (req, res) => {
    const complaint = complaintId(req);
    if (complaint && req.session.user?.role === 'client') return res.redirect(complaintTarget(complaint));
    if (!complaint && req.session.user) return res.redirect(homeFor(req.session.user.role));
    res.render('register', { error: '', values: complaint ? {role:'client'} : {}, complaint });
});

router.post('/register', rateLimit, async (req, res, next) => {
    const complaint = complaintId(req);
    const values = {
        role: complaint ? 'client' : clean(req.body.role),
        firstName: clean(req.body.firstName),
        lastName: clean(req.body.lastName),
        email: clean(req.body.email).toLowerCase(),
        phone: clean(req.body.phone)
    };
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const fail = (error, code = 400) => res.status(code).render('register', { error, values, complaint });

    if (req.body.consent !== 'yes') return fail('Подтвердите согласие на обработку персональных данных.');
    if (!['photographer', 'client'].includes(values.role)) return fail('Выберите тип аккаунта.');
    if (!values.firstName || !values.lastName || values.firstName.length > 100 || values.lastName.length > 100)
        return fail('Укажите имя и фамилию (до 100 символов).');
    if (values.email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email))
        return fail('Укажите корректную электронную почту.');
    if (values.phone.length > 20) return fail('Телефон должен содержать не более 20 символов.');
    if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72)
        return fail('Пароль: от 8 символов, не более 72 байт.');

    const spec = roles[values.role];
    try {
        const hash = await bcrypt.hash(password, 12);
        const { rows } = await db.query(
            'INSERT INTO ' + spec.table +
            ' (first_name, last_name, email, phone, password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING ' +
            spec.id + ' AS id, first_name, last_name, email',
            [values.firstName, values.lastName, values.email, values.phone || null, hash]
        );
        const target = complaint ? complaintTarget(complaint) : destination(req,values.role);
        await beginSession(req, rows[0], values.role);
        return res.redirect(target);
    } catch (err) {
        if (err.code === '23505') return fail('Аккаунт с этой почтой и ролью уже существует.', 409);
        next(err);
    }
});

router.post('/logout', (req, res, next) => {
    req.session.destroy(err => {
        if (err) return next(err);
        res.clearCookie('connect.sid', { path: '/' });
        res.redirect('/');
    });
});

module.exports = { router, homeFor, beginSession, rateLimit };
