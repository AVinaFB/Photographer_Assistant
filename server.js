require('dotenv').config();

const express = require('express');
const path = require('path');
const crypto = require('crypto');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const db = require('./db');
const auth = require('./routes/auth');
const settings = require('./routes/settings');
const portfolio = require('./routes/portfolio');
const galleries = require('./routes/galleries');
const clients = require('./routes/clients');
const statistics = require('./routes/statistics');
const clientArea = require('./routes/client-area');
const moderation = require('./routes/moderation');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const production = process.env.NODE_ENV === 'production';

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    throw new Error('Добавьте SESSION_SECRET длиной не менее 32 символов в .env');
}
if (production) app.set('trust proxy', 1);

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(express.json({ limit: '32kb' }));

// Старый public/uploads не раздаётся: закрытые снимки будут доступны
// только через отдельный маршрут с проверкой прав клиента.
app.use('/v2', express.static(path.join(__dirname, 'public', 'v2')));

app.use(session({
    store: new PgSession({
        pool: db,
        tableName: 'user_sessions',
        createTableIfMissing: true
    }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: production,
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000
    }
}));

// Токен защищает формы от отправки запросов с другого сайта.
app.use((req, res, next) => {
    res.locals.user = req.session.user || null;
    if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('hex');
    res.locals.csrfToken = req.session.csrfToken;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const supplied = req.body?._csrf || req.get('x-csrf-token');
        if (typeof supplied !== 'string' || supplied !== req.session.csrfToken) {
            return res.status(403).render('message-v2', {
                title: 'Запрос отклонён',
                message: 'Обновите страницу и повторите действие.',
                backUrl: '/'
            });
        }
    }
    next();
});

function requireRole(role) {
    return (req, res, next) => {
        if (role === 'client' && req.method === 'GET' &&
            (!req.session.user || req.session.user.role !== 'client')) {
            const match = /^\/client\/galleries\/([1-9]\d{0,9})$/.exec(req.originalUrl.split('?')[0]);
            if (match && Number(match[1]) <= 2147483647) return res.redirect('/gallery-login/' + match[1]);
        }
        if (!req.session.user) return res.redirect('/login');
        if (req.session.user.role !== role) {
            return res.status(403).render('message-v2', {
                title: 'Доступ запрещён',
                message: 'Эта страница недоступна для вашей роли.',
                backUrl: '/'
            });
        }
        next();
    };
}

app.get('/', (req, res) => {
    if (req.session.user) return res.redirect(auth.homeFor(req.session.user.role));
    res.render('landing');
});

app.use(auth.router);
app.use('/settings', requireRole('photographer'), settings);
app.use('/portfolio', requireRole('photographer'), portfolio.router);
app.use('/p', clientArea.publicRouter);
app.use('/p', portfolio.publicRouter);
app.use('/galleries', requireRole('photographer'), galleries);
app.use('/clients', requireRole('photographer'), clients);
app.use('/statistics', requireRole('photographer'), statistics);

app.get('/dashboard', requireRole('photographer'), (req, res) => {
    res.render('index', { active: 'dashboard' });
});

app.use('/client', requireRole('client'), clientArea.router);
app.use('/admin', requireRole('admin'), moderation.router);

app.use((req, res) => res.status(404).render('message-v2', {
    title: 'Страница не найдена', message: 'Проверьте адрес страницы.', backUrl: '/'
}));
app.use((err, req, res, next) => {
    console.error('Ошибка приложения:', err.code || err.name);
    if (res.headersSent) return next(err);
    res.status(500).render('message-v2', {
        title: 'Ошибка сервера', message: 'Попробуйте ещё раз немного позже.', backUrl: '/'
    });
});

async function start() {
    const result = await db.query('SELECT current_database() AS name');
    if (result.rows[0].name !== 'photographer_assistant_v2') {
        throw new Error('Приложение подключено не к photographer_assistant_v2');
    }
    app.listen(PORT, () => console.log('Photographer Assistant: http://localhost:' + PORT));
}
if (require.main === module) {
    start().catch(err => {
        console.error('Не удалось запустить приложение:', err.message);
        process.exitCode = 1;
        db.end().catch(() => {});
    });
}
module.exports = app;
