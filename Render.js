const express = require('express');
const path = require('path');
const session = require('express-session');
const multer = require('multer');
const db = require('./db-render');

const app = express();
// ✅ АДАПТАЦИЯ ДЛЯ RENDER: Берём порт из переменной окружения
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ✅ АДАПТАЦИЯ ДЛЯ RENDER: Секрет сессии лучше брать из переменных окружения, 
// но пока оставим как есть (можно поменять позже в настройках Render)
app.use(session({
    secret: process.env.SESSION_SECRET || 'photography_secret_key_change_me',
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false } // На Render HTTPS уже есть, но для тестов оставим false
}));

// ✅ ВАЖНО ДЛЯ RENDER: На хостинге нельзя писать файлы в папку public/uploads
// (она может быть доступна только для чтения). 
// Для реального проекта нужно использовать облачное хранилище (AWS S3, Cloudinary).
// Пока оставим стандартное хранение, но имейте в виду, что загруженные фото могут пропасть при перезапуске.
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, path.join(__dirname, 'public/uploads'));
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});
const upload = multer({ storage: storage });

function requirePhotographer(req, res, next) {
    if (req.session.user && req.session.user.role === 'photographer') return next();
    res.redirect('/login');
}

function requireClient(req, res, next) {
    if (req.session.user && req.session.user.role === 'client') return next();
    res.redirect('/login');
}

function requireAdmin(req, res, next) {
    if (req.session && req.session.user && req.session.user.role === 'admin') {
        return next();
    }
    return res.redirect('/login');
}

app.get('/', (req, res) => { res.render('landing'); });
app.get('/login', (req, res) => { res.render('login', { error: null }); });

app.post('/login', async (req, res) => {
    const email = (req.body.email || '').trim();
    const password = req.body.password || '';

    try {
        let user = null;
        let role = null;

        const adminResult = await db.query('SELECT * FROM admin WHERE LOWER(email) = LOWER($1)', [email]);
        if (adminResult.rows.length > 0) {
            user = adminResult.rows[0];
            role = 'admin';
        } else {
            const photographerResult = await db.query('SELECT * FROM photographer WHERE LOWER(email) = LOWER($1)', [email]);
            if (photographerResult.rows.length > 0) {
                user = photographerResult.rows[0];
                role = 'photographer';
            } else {
                const clientResult = await db.query('SELECT * FROM client WHERE LOWER(email) = LOWER($1)', [email]);
                if (clientResult.rows.length > 0) {
                    user = clientResult.rows[0];
                    role = 'client';
                }
            }
        }

        if (!user) {
            return res.render('login', { error: 'Пользователь не найден' });
        }

        const isMatch = (user.password_hash === 'hash_' + password) || (user.password_hash === password);
        if (!isMatch) {
            return res.render('login', { error: 'Неверный пароль' });
        }

        req.session.user = {
            id: role === 'admin'
                ? (user.admin_id || user.id)
                : (role === 'photographer' ? user.photographer_id : user.client_id),
            firstName: user.first_name || user.email.split('@')[0],
            lastName: user.last_name || '',
            email: user.email,
            role: role
        };

        if (role === 'admin') return res.redirect('/admin');
        if (role === 'photographer') return res.redirect('/dashboard');
        return res.redirect('/client/galleries');
    } catch (err) {
        console.error('Ошибка авторизации:', err);
        return res.status(500).send('Ошибка авторизации');
    }
});
app.get('/logout', (req, res) => { req.session.destroy(() => { res.redirect('/'); }); });

app.get('/register', (req, res) => {
    res.render('register', { error: null });
});

app.post('/register', async (req, res) => {
    const { role, firstName, lastName, email, phone, password } = req.body;
    const cleanEmail = (email || '').trim().toLowerCase();
    const cleanFirstName = (firstName || '').trim();
    const cleanLastName = (lastName || '').trim();
    const cleanPhone = (phone || '').trim() || null;

    if (role !== 'client' && role !== 'photographer') {
        return res.render('register', { error: 'Выберите роль: Клиент или Фотограф' });
    }

    if (!cleanEmail || !password) {
        return res.render('register', { error: 'Заполните email и пароль' });
    }

    try {
        // Проверяем дубликат в целевой таблице по выбранной роли
        if (role === 'photographer') {
            const existsPh = await db.query(
                'SELECT photographer_id FROM photographer WHERE LOWER(email) = $1',
                [cleanEmail]
            );
            if (existsPh.rows.length > 0) {
                return res.render('register', { error: 'Фотограф с таким email уже зарегистрирован' });
            }

            const passwordHash = 'hash_' + password;
            let phInsert;
            try {
                phInsert = await db.query(
                    `INSERT INTO photographer (email, password_hash, phone, first_name, last_name)
                     VALUES ($1, $2, $3, $4, $5)
                     RETURNING photographer_id, first_name, last_name, email`,
                    [cleanEmail, passwordHash, cleanPhone, cleanFirstName || null, cleanLastName || null]
                );
            } catch (colErr) {
                phInsert = await db.query(
                    `INSERT INTO photographer (email, password_hash, first_name, last_name)
                     VALUES ($1, $2, $3, $4)
                     RETURNING photographer_id, first_name, last_name, email`,
                    [cleanEmail, passwordHash, cleanFirstName || null, cleanLastName || null]
                );
            }

            const createdPh = phInsert.rows[0];
            req.session.user = {
                id: createdPh.photographer_id,
                firstName: createdPh.first_name || cleanFirstName,
                lastName: createdPh.last_name || cleanLastName,
                email: createdPh.email,
                role: 'photographer'
            };
            return res.redirect('/dashboard');
        }

        // role === 'client'
        const existsCl = await db.query(
            'SELECT client_id FROM client WHERE LOWER(email) = $1',
            [cleanEmail]
        );
        if (existsCl.rows.length > 0) {
            return res.render('register', { error: 'Клиент с таким email уже зарегистрирован' });
        }

        const passwordHash = 'hash_' + password;
        let clInsert;
        try {
            clInsert = await db.query(
                `INSERT INTO client (email, password_hash, phone, first_name, last_name)
                 VALUES ($1, $2, $3, $4, $5)
                 RETURNING client_id, first_name, last_name, email`,
                [cleanEmail, passwordHash, cleanPhone, cleanFirstName || null, cleanLastName || null]
            );
        } catch (colErr) {
            clInsert = await db.query(
                `INSERT INTO client (email, password_hash, phone)
                 VALUES ($1, $2, $3)
                 RETURNING client_id, email`,
                [cleanEmail, passwordHash, cleanPhone]
            );
        }

        const createdCl = clInsert.rows[0];
        req.session.user = {
            id: createdCl.client_id,
            firstName: createdCl.first_name || cleanFirstName || cleanEmail.split('@')[0],
            lastName: createdCl.last_name || cleanLastName || '',
            email: createdCl.email,
            role: 'client'
        };
        return res.redirect('/client/galleries');
    } catch (err) {
        console.error('Ошибка при регистрации:', err);
        return res.render('register', { error: 'Ошибка при сохранении аккаунта в базе данных' });
    }
});

// Кабинет фотографа
app.get('/dashboard', requirePhotographer, async (req, res) => {
    try {
        const phRes = await db.query(
            'SELECT first_name, last_name, email FROM photographer WHERE photographer_id = $1',
            [req.session.user.id]
        );
        const ph = phRes.rows[0] || {};
        const fallback = (ph.email || req.session.user.email || 'Фотограф').split('@')[0];
        const firstName = (ph.first_name || req.session.user.firstName || fallback).trim();
        const lastName = (ph.last_name || req.session.user.lastName || '').trim();

        req.session.user.firstName = firstName;
        req.session.user.lastName = lastName;

        return res.render('index', {
            firstName,
            lastName,
            heroImage: req.session.user.heroImage || ''
        });
    } catch (err) {
        console.error(err);
        return res.status(500).send('Ошибка загрузки кабинета фотографа');
    }
});
// Просмотр галерей ТОЛЬКО текущего фотографа
app.get('/galleries', requirePhotographer, async (req, res) => {
    try {
        const result = await db.query(`
            SELECT g.*, p.file_url AS cover_photo 
            FROM gallery g 
            LEFT JOIN photo p ON g.cover_photo_id = p.photo_id 
            WHERE g.photographer_id = $1 
            ORDER BY g.gallery_id DESC;
        `, [req.session.user.id]);
        res.render('galleries', { galleries: result.rows, firstName: req.session.user.firstName, lastName: req.session.user.lastName });
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка загрузки галерей');
    }
});

app.post('/galleries/create', requirePhotographer, async (req, res) => {
    const { title, expiry_date, client_email } = req.body;
    try {
        let clientResult = await db.query('SELECT client_id FROM client WHERE email = $1', [client_email]);
        let clientId;
        if (clientResult.rows.length > 0) {
            clientId = clientResult.rows[0].client_id;
        } else {
            const newClient = await db.query(`INSERT INTO client (email, first_name, last_name, password_hash) VALUES ($1, 'Клиент', 'Новый', 'placeholder') RETURNING client_id`, [client_email]);
            clientId = newClient.rows[0].client_id;
        }
        const accessLink = 'gal_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
        const newGallery = await db.query(`INSERT INTO gallery (photographer_id, client_id, title, status, access_link, access_expires_at) VALUES ($1, $2, $3, 'draft', $4, $5) RETURNING gallery_id`, [req.session.user.id, clientId, title, accessLink, expiry_date]);
        res.redirect(`/galleries/${newGallery.rows[0].gallery_id}/edit`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка создания галереи');
    }
});

// Редактирование галереи с проверкой принадлежности фотографу
app.get('/galleries/:id/edit', requirePhotographer, async (req, res) => {
    const galleryId = req.params.id;
    try {
        const galleryResult = await db.query(
            'SELECT * FROM gallery WHERE gallery_id = $1 AND photographer_id = $2', 
            [galleryId, req.session.user.id]
        );
        if (galleryResult.rows.length === 0) return res.status(404).send('Галерея не найдена или доступ запрещен');

        const photosResult = await db.query(`
            SELECT p.*, 
                   COALESCE(pm.is_deep_retouch, false) AS is_deep_retouch,
                   COALESCE(pm.is_portfolio, false) AS is_portfolio,
                   pm.comment
            FROM photo p
            LEFT JOIN photo_meta pm ON p.photo_id = pm.photo_id
            WHERE p.gallery_id = $1 ORDER BY p.photo_id ASC
        `, [galleryId]);

        const reviewResult = await db.query(`
            SELECT r.*, c.first_name, c.last_name, c.email
            FROM review r
            JOIN gallery g ON r.gallery_id = g.gallery_id
            JOIN client c ON g.client_id = c.client_id
            WHERE r.gallery_id = $1 
            ORDER BY r.review_id DESC LIMIT 1
        `, [galleryId]);

        const reviewData = reviewResult.rows.length > 0 ? reviewResult.rows[0] : null;

        res.render('gallery-edit', {
            gallery: { ...galleryResult.rows[0], gallery_comment: reviewData ? reviewData.comment : '' },
            review: reviewData,
            photos: photosResult.rows,
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName
        });
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка');
    }
});

app.post('/galleries/:id/update', requirePhotographer, async (req, res) => {
    const galleryId = req.params.id;
    const { title, expiry_date } = req.body;
    try {
        await db.query(
            'UPDATE gallery SET title = $1, access_expires_at = $2 WHERE gallery_id = $3 AND photographer_id = $4',
            [title, expiry_date, galleryId, req.session.user.id]
        );
        res.redirect('/galleries');
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка обновления галереи');
    }
});

app.post('/galleries/:id/upload', requirePhotographer, upload.array('photos', 50), async (req, res) => {
    const galleryId = req.params.id;
    if (!req.files || req.files.length === 0) return res.status(400).send('Файлы не выбраны');
    try {
        const galCheck = await db.query('SELECT gallery_id FROM gallery WHERE gallery_id = $1 AND photographer_id = $2', [galleryId, req.session.user.id]);
        if (galCheck.rows.length === 0) return res.status(403).send('Доступ запрещен');

        for (let file of req.files) {
            const fileUrl = `/uploads/${file.filename}`;
            const photoResult = await db.query(`INSERT INTO photo (gallery_id, file_url) VALUES ($1, $2) RETURNING photo_id`, [galleryId, fileUrl]);
            const galleryCoverCheck = await db.query('SELECT cover_photo_id FROM gallery WHERE gallery_id = $1', [galleryId]);
            if (galleryCoverCheck.rows.length > 0 && !galleryCoverCheck.rows[0].cover_photo_id) {
                await db.query('UPDATE gallery SET cover_photo_id = $1 WHERE gallery_id = $2', [photoResult.rows[0].photo_id, galleryId]);
            }
        }
        res.redirect(`/galleries/${galleryId}/edit`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка загрузки файлов');
    }
});

app.get('/galleries/:galleryId/set-cover/:photoId', requirePhotographer, async (req, res) => {
    const { galleryId, photoId } = req.params;
    try {
        await db.query('UPDATE gallery SET cover_photo_id = $1 WHERE gallery_id = $2 AND photographer_id = $3', [photoId, galleryId, req.session.user.id]);
        res.redirect(`/galleries/${galleryId}/edit`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка');
    }
});

app.post('/galleries/:galleryId/delete', requirePhotographer, async (req, res) => {
    const { galleryId } = req.params;
    try {
        const galCheck = await db.query(
            'SELECT gallery_id FROM gallery WHERE gallery_id = $1 AND photographer_id = $2',
            [galleryId, req.session.user.id]
        );

        if (galCheck.rows.length === 0) {
            return res.status(403).send('Доступ запрещен или галерея не найдена');
        }

        await db.query('UPDATE gallery SET cover_photo_id = NULL WHERE gallery_id = $1', [galleryId]);
        await db.query('DELETE FROM review WHERE gallery_id = $1', [galleryId]);
        await db.query(`
            DELETE FROM photo_meta 
            WHERE photo_id IN (SELECT photo_id FROM photo WHERE gallery_id = $1)
        `, [galleryId]);
        await db.query('DELETE FROM photo WHERE gallery_id = $1', [galleryId]);
        await db.query('DELETE FROM gallery WHERE gallery_id = $1 AND photographer_id = $2', [galleryId, req.session.user.id]);

        res.redirect('/galleries');
    } catch (err) {
        console.error('Ошибка при удалении галереи:', err);
        res.status(500).send('Не удалось удалить галерею из-за ошибки в БД');
    }
});

app.post('/galleries/:galleryId/photo/:photoId/delete', requirePhotographer, async (req, res) => {
    const { galleryId, photoId } = req.params;
    try {
        const galCheck = await db.query(
            'SELECT gallery_id FROM gallery WHERE gallery_id = $1 AND photographer_id = $2',
            [galleryId, req.session.user.id]
        );
        if (galCheck.rows.length === 0) return res.status(403).send('Доступ запрещен');

        await db.query('UPDATE gallery SET cover_photo_id = NULL WHERE gallery_id = $1 AND cover_photo_id = $2', [galleryId, photoId]);
        await db.query('DELETE FROM photo_meta WHERE photo_id = $1', [photoId]);
        await db.query('DELETE FROM photo WHERE photo_id = $1 AND gallery_id = $2', [photoId, galleryId]);

        res.redirect(`/galleries/${galleryId}/edit`);
    } catch (err) {
        console.error('Ошибка при удалении фото:', err);
        res.status(500).send('Не удалось удалить фотографию');
    }
});

// Кабинет клиента
// Кабинет клиента
app.get('/client/galleries', requireClient, async (req, res) => {
    try {
        const clientRes = await db.query(
            'SELECT * FROM client WHERE client_id = $1',
            [req.session.user.id]
        );
        const clientRow = clientRes.rows[0] || {};
        const firstName = clientRow.first_name || req.session.user.firstName || '';
        const lastName = clientRow.last_name || req.session.user.lastName || '';

        const result = await db.query(`
            SELECT g.*, p.file_url AS cover_photo,
                   ph.first_name AS photographer_first_name,
                   ph.last_name AS photographer_last_name,
                   (SELECT COUNT(*) FROM photo WHERE photo.gallery_id = g.gallery_id) AS photos_count
            FROM gallery g 
            LEFT JOIN photo p ON g.cover_photo_id = p.photo_id 
            JOIN photographer ph ON g.photographer_id = ph.photographer_id
            WHERE g.client_id = $1 ORDER BY g.gallery_id DESC;
        `, [req.session.user.id]);

        res.render('client-galleries', {
            galleries: result.rows,
            firstName,
            lastName
        });
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка загрузки галерей клиента');
    }
});

app.get('/client/galleries/:id', requireClient, async (req, res) => {
    const galleryId = req.params.id;
    try {
        const galleryResult = await db.query('SELECT * FROM gallery WHERE gallery_id = $1 AND client_id = $2', [galleryId, req.session.user.id]);
        if (galleryResult.rows.length === 0) return res.status(404).send('Галерея не найдена');

        const photosResult = await db.query(`
            SELECT p.*, 
                   COALESCE(pm.is_deep_retouch, false) AS is_deep_retouch,
                   COALESCE(pm.is_portfolio, false) AS is_portfolio,
                   pm.comment
            FROM photo p LEFT JOIN photo_meta pm ON p.photo_id = pm.photo_id
            WHERE p.gallery_id = $1 ORDER BY p.photo_id ASC
        `, [galleryId]);

        const reviewResult = await db.query('SELECT comment FROM review WHERE gallery_id = $1 ORDER BY review_id DESC LIMIT 1', [galleryId]);
        const galleryComment = reviewResult.rows.length > 0 ? reviewResult.rows[0].comment : '';

        res.render('client-gallery', {
            gallery: { ...galleryResult.rows[0], gallery_comment: galleryComment },
            photos: photosResult.rows,
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName
        });
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка загрузки галереи');
    }
});

app.post('/client/galleries/:galleryId/photo/:photoId/toggle', requireClient, async (req, res) => {
    const { galleryId, photoId } = req.params;
    const { action_type } = req.body;
    try {
        const currentMeta = await db.query('SELECT * FROM photo_meta WHERE photo_id = $1', [photoId]);
        let isRetouch = false;
        let isPortfolio = false;
        let commentText = '';

        if (currentMeta.rows.length > 0) {
            isRetouch = currentMeta.rows[0].is_deep_retouch;
            isPortfolio = currentMeta.rows[0].is_portfolio;
            commentText = currentMeta.rows[0].comment || '';
        }

        if (action_type === 'retouch') isRetouch = !isRetouch;
        else if (action_type === 'portfolio') isPortfolio = !isPortfolio;

        await db.query(`
            INSERT INTO photo_meta (photo_id, is_deep_retouch, is_portfolio, comment)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (photo_id) 
            DO UPDATE SET 
                is_deep_retouch = EXCLUDED.is_deep_retouch,
                is_portfolio = EXCLUDED.is_portfolio
        `, [photoId, isRetouch, isPortfolio, commentText]);

        res.redirect(`/client/galleries/${galleryId}`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка переключения флага');
    }
});

app.post('/client/galleries/:galleryId/photo/:photoId/comment', requireClient, async (req, res) => {
    const { galleryId, photoId } = req.params;
    const { comment } = req.body;
    try {
        const currentMeta = await db.query('SELECT * FROM photo_meta WHERE photo_id = $1', [photoId]);
        let isRetouch = false;
        let isPortfolio = false;

        if (currentMeta.rows.length > 0) {
            isRetouch = currentMeta.rows[0].is_deep_retouch;
            isPortfolio = currentMeta.rows[0].is_portfolio;
        }

        await db.query(`
            INSERT INTO photo_meta (photo_id, is_deep_retouch, is_portfolio, comment)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (photo_id) 
            DO UPDATE SET comment = EXCLUDED.comment
        `, [photoId, isRetouch, isPortfolio, comment || '']);

        res.redirect(`/client/galleries/${galleryId}`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка сохранения комментария к фото');
    }
});

app.post('/client/galleries/:galleryId/update-review', requireClient, async (req, res) => {
    const { galleryId } = req.params;
    const { gallery_comment } = req.body;
    try {
        const existingReview = await db.query('SELECT review_id FROM review WHERE gallery_id = $1', [galleryId]);
        
        if (existingReview.rows.length > 0) {
            await db.query('UPDATE review SET comment = $1 WHERE gallery_id = $2', [gallery_comment, galleryId]);
        } else {
            await db.query('INSERT INTO review (gallery_id, comment, rating) VALUES ($1, $2, 5)', [galleryId, gallery_comment]);
        }

        res.redirect(`/client/galleries/${galleryId}`);
    } catch (err) {
        console.error(err);
        res.status(500).send('Ошибка сохранения отзыва');
    }
});

// ПОРТФОЛИО: Список проектов для фотографа
app.get('/portfolio', requirePhotographer, async (req, res) => {
    try {
        const result = await db.query(
            'SELECT * FROM portfolio WHERE photographer_id = $1 ORDER BY portfolio_id DESC',
            [req.session.user.id]
        );

        res.render('portfolio', {
            portfolioItems: result.rows,
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName
        });
    } catch (err) {
        console.error('Ошибка загрузки портфолио:', err);
        res.status(500).send('Ошибка загрузки портфолио');
    }
});

// ПОРТФОЛИО: Создание проекта с обязательной загрузкой обложки
app.post('/portfolio/create', requirePhotographer, upload.single('portfolio_image'), async (req, res) => {
    const { title, description } = req.body;
    try {
        const imageUrl = req.file ? `/uploads/${req.file.filename}` : 'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?auto=format&fit=crop&w=600&q=80';
        const accessLink = 'port_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
        
        const newProj = await db.query(`
            INSERT INTO portfolio (photographer_id, title, description, image_url, access_link) 
            VALUES ($1, $2, $3, $4, $5) RETURNING portfolio_id
        `, [req.session.user.id, title, description, imageUrl, accessLink]);

        res.redirect(`/portfolio/${newProj.rows[0].portfolio_id}`);
    } catch (err) {
        console.error('Ошибка создания проекта портфолио:', err);
        res.status(500).send('Ошибка создания проекта: ' + err.message);
    }
});

// ПОРТФОЛИО: Детальная страница редактирования проекта фотографом
app.get('/portfolio/:id', requirePhotographer, async (req, res) => {
    const portfolioId = req.params.id;
    try {
        // Получаем проект, проверяя, что он принадлежит текущему фотографу
        const projectResult = await db.query(
            'SELECT * FROM portfolio WHERE portfolio_id = $1 AND photographer_id = $2',
            [portfolioId, req.session.user.id]
        );
        
        if (projectResult.rows.length === 0) {
            return res.status(404).send('Проект не найден или доступ запрещен');
        }

        // Получаем все блоки (фото и текст) этого портфолио
        const contentResult = await db.query(
            'SELECT * FROM portfolio_content WHERE portfolio_id = $1 ORDER BY sort_order ASC',
            [portfolioId]
        );

        // Рендерим страницу, передавая данные в ваш portfolio-detail.ejs
        res.render('portfolio-detail', {
            project: projectResult.rows[0],
            contents: contentResult.rows,
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName
        });
    } catch (err) {
        console.error('Ошибка загрузки проекта портфолио:', err);
        res.status(500).send('Ошибка сервера при загрузке проекта');
    }
});

// ПОРТФОЛИО: Удаление отдельной фотографии
app.post('/portfolio/:id/photo/:contentId/delete', requirePhotographer, async (req, res) => {
    const { id, contentId } = req.params;
    try {
        // Проверяем, что проект принадлежит этому фотографу
        const projCheck = await db.query(
            'SELECT portfolio_id FROM portfolio WHERE portfolio_id = $1 AND photographer_id = $2',
            [id, req.session.user.id]
        );
        if (projCheck.rows.length === 0) return res.status(403).send('Доступ запрещен');

        // Удаляем блок с картинкой
        await db.query(
            'DELETE FROM portfolio_content WHERE content_id = $1 AND portfolio_id = $2 AND type = $3',
            [contentId, id, 'image']
        );

        res.redirect(`/portfolio/${id}`);
    } catch (err) {
        console.error('Ошибка удаления фото из портфолио:', err);
        res.status(500).send('Ошибка удаления фото');
    }
});

// ПОРТФОЛИО: Установка обложки
app.post('/portfolio/:id/set-cover', requirePhotographer, async (req, res) => {
    const portfolioId = req.params.id;
    const { image_url } = req.body;
    try {
        await db.query(
            'UPDATE portfolio SET image_url = $1 WHERE portfolio_id = $2 AND photographer_id = $3',
            [image_url, portfolioId, req.session.user.id]
        );
        res.redirect(`/portfolio/${portfolioId}`);
    } catch (err) {
        console.error('Ошибка установки обложки:', err);
        res.status(500).send('Ошибка установки обложки');
    }
});

// ПОРТФОЛИО: Сохранение текстового блока
app.post('/portfolio/:id/save-text', requirePhotographer, async (req, res) => {
    const portfolioId = req.params.id;
    const textContent = (req.body.text_content || '').trim();
    
    // Определяем позицию: если 'end', ставим большой sort_order, иначе 0
    const position = req.body.position === 'end' ? 'end' : 'start'; 
    const sortOrder = position === 'end' ? 999999 : 0;

    try {
        // Проверяем, что проект принадлежит этому фотографу
        const projCheck = await db.query(
            'SELECT portfolio_id FROM portfolio WHERE portfolio_id = $1 AND photographer_id = $2',
            [portfolioId, req.session.user.id]
        );
        if (projCheck.rows.length === 0) return res.status(403).send('Доступ запрещен');

        // Проверяем, существует ли уже текстовый блок
        const existingText = await db.query(
            `SELECT content_id FROM portfolio_content WHERE portfolio_id = $1 AND type = 'text'`,
            [portfolioId]
        );

        if (textContent) {
            if (existingText.rows.length > 0) {
                // Обновляем существующий текст (без столбца position)
                await db.query(
                    `UPDATE portfolio_content 
                     SET content_value = $1, sort_order = $2 
                     WHERE portfolio_id = $3 AND type = 'text'`,
                    [textContent, sortOrder, portfolioId]
                );
            } else {
                // Создаем новый текст (без столбца position)
                await db.query(
                    `INSERT INTO portfolio_content (portfolio_id, type, content_value, sort_order)
                     VALUES ($1, 'text', $2, $3)`,
                    [portfolioId, textContent, sortOrder]
                );
            }
        } else {
            // Если текст стерли, удаляем его
            await db.query(
                `DELETE FROM portfolio_content WHERE portfolio_id = $1 AND type = 'text'`,
                [portfolioId]
            );
        }

        return res.redirect(`/portfolio/${portfolioId}`);
    } catch (err) {
        console.error('Ошибка сохранения текста:', err);
        return res.status(500).send('Ошибка сохранения текста');
    }
});

// ПОРТФОЛИО: Удаление текстового блока
app.post('/portfolio/:id/delete-text', requirePhotographer, async (req, res) => {
    const portfolioId = req.params.id;
    try {
        // Проверяем владельца
        const projCheck = await db.query(
            'SELECT portfolio_id FROM portfolio WHERE portfolio_id = $1 AND photographer_id = $2',
            [portfolioId, req.session.user.id]
        );
        if (projCheck.rows.length === 0) return res.status(403).send('Доступ запрещен');

        // Удаляем текст
        await db.query(
            `DELETE FROM portfolio_content WHERE portfolio_id = $1 AND type = 'text'`,
            [portfolioId]
        );

        res.redirect(`/portfolio/${portfolioId}`);
    } catch (err) {
        console.error('Ошибка удаления текста:', err);
        res.status(500).send('Ошибка удаления текста');
    }
});

// ПОРТФОЛИО: Публичный просмотр для клиентов
app.get('/p/:link', async (req, res) => {
    const link = req.params.link;

    try {
        // Получаем портфолио
        const projectResult = await db.query(
            'SELECT * FROM portfolio WHERE access_link = $1',
            [link]
        );

        if (projectResult.rows.length === 0) {
            return res.status(404).send('Портфолио не найдено или ссылка устарела');
        }

        const project = projectResult.rows[0];

        // Получаем содержимое портфолио
        const contentResult = await db.query(
            `SELECT *
             FROM portfolio_content
             WHERE portfolio_id = $1
             ORDER BY sort_order ASC`,
            [project.portfolio_id]
        );

        const contents = contentResult.rows || [];

        // Получаем данные фотографа
        const phRes = await db.query(
            `SELECT first_name, last_name
             FROM photographer
             WHERE photographer_id = $1`,
            [project.photographer_id]
        );

        const ph = phRes.rows[0] || {};

        // Передаём данные в EJS
        res.render('portfolio-public', {
            project,
            contents,
            firstName: ph.first_name || '',
            lastName: ph.last_name || '',
            photographerId: project.photographer_id
        });

    } catch (err) {
        console.error('Ошибка публичного просмотра портфолио:', err);
        res.status(500).send('Ошибка сервера');
    }
});

// ПОРТФОЛИО: Удаление проекта
app.post('/portfolio/:id/delete', requirePhotographer, async (req, res) => {
    const portfolioId = req.params.id;
    try {
        await db.query('DELETE FROM portfolio_content WHERE portfolio_id = $1', [portfolioId]);
        await db.query('DELETE FROM portfolio WHERE portfolio_id = $1 AND photographer_id = $2', [portfolioId, req.session.user.id]);
        res.redirect('/portfolio');
    } catch (err) {
        console.error('Ошибка удаления проекта:', err);
        res.status(500).send('Ошибка удаления');
    }
});


// Клиенты фотографа
app.get('/clients', requirePhotographer, async (req, res) => {
    const photographerId = req.session.user.id;
    const tab = req.query.tab || 'all';
    const search = (req.query.search || '').trim().toLowerCase();
    const sessionTypeFilter = (req.query.sessionType || '').trim().toLowerCase();
    const paymentStatusFilter = (req.query.paymentStatus || '').trim().toLowerCase();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const perPage = 8;

    try {
        const clientsQuery = await db.query(`
            SELECT 
                c.*,
                COUNT(g.gallery_id) AS total_sessions,
                MAX(g.access_expires_at) AS latest_session_date,
                (
                    SELECT g2.title 
                    FROM gallery g2 
                    WHERE g2.client_id = c.client_id AND g2.photographer_id = $1 
                    ORDER BY g2.gallery_id DESC LIMIT 1
                ) AS latest_gallery_title,
                (
                    SELECT g2.status 
                    FROM gallery g2 
                    WHERE g2.client_id = c.client_id AND g2.photographer_id = $1 
                    ORDER BY g2.gallery_id DESC LIMIT 1
                ) AS latest_gallery_status
            FROM client c
            JOIN gallery g ON g.client_id = c.client_id
            WHERE g.photographer_id = $1
            GROUP BY c.client_id
            ORDER BY c.client_id DESC;
        `, [photographerId]);

        let allClients = clientsQuery.rows.map((row, idx) => {
            const emailPrefix = row.email ? row.email.split('@')[0] : 'Client';
            const fullName = [row.first_name, row.last_name].filter(Boolean).join(' ').trim() || emailPrefix;
            const shortName = (row.first_name && row.last_name)
                ? `${row.first_name[0]}. ${row.last_name}`
                : fullName;

            const rawStatus = (row.latest_gallery_status || 'draft').toLowerCase();
            const isPending = rawStatus === 'draft' || rawStatus === 'pending' || rawStatus === 'new';
            const paymentStatus = isPending ? 'Pending' : 'Paid';
            const isArchived = rawStatus === 'archived' || rawStatus === 'cancelled';

            const rawType = (row.latest_gallery_title || 'Portrait').toLowerCase();
            let badgeType = 'Portrait';
            if (rawType.includes('wed') || rawType.includes('свад')) badgeType = 'Wedding';
            else if (rawType.includes('edit') || rawType.includes('фэшн') || rawType.includes('fashion')) badgeType = 'EDITORIAL';

            const formattedDate = row.latest_session_date
                ? new Date(row.latest_session_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                : '—';

            return {
                id: row.client_id,
                name: shortName,
                fullName,
                email: row.email || '',
                phone: row.phone || '',
                sessionType: badgeType,
                formattedDate,
                totalSessions: Math.max(1, Number(row.total_sessions) || 1),
                paymentStatus,
                isPending,
                isArchived,
                isRecent: idx < 5
            };
        });

        const totalClientsCount = allClients.filter(c => !c.isArchived).length;

        let filtered = [...allClients];
        if (tab === 'pending') filtered = filtered.filter(c => !c.isArchived && c.isPending);
        else if (tab === 'completed') filtered = filtered.filter(c => !c.isArchived && !c.isPending);
        else if (tab === 'archived') filtered = filtered.filter(c => c.isArchived);
        else if (tab === 'recent') filtered = filtered.filter(c => !c.isArchived && c.isRecent);
        else filtered = filtered.filter(c => !c.isArchived);

        if (search) {
            filtered = filtered.filter(c =>
                c.name.toLowerCase().includes(search) ||
                c.fullName.toLowerCase().includes(search) ||
                c.email.toLowerCase().includes(search) ||
                c.phone.toLowerCase().includes(search) ||
                c.sessionType.toLowerCase().includes(search)
            );
        }
        if (sessionTypeFilter) {
            filtered = filtered.filter(c => c.sessionType.toLowerCase() === sessionTypeFilter);
        }
        if (paymentStatusFilter) {
            filtered = filtered.filter(c => c.paymentStatus.toLowerCase() === paymentStatusFilter);
        }

        const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
        const currentPage = Math.min(page, totalPages);
        const paginatedClients = filtered.slice((currentPage - 1) * perPage, currentPage * perPage);

        const activityQuery = await db.query(`
            SELECT * FROM (
                SELECT 
                    'Gallery "' || g.title || '" (' || g.status || ')' AS title,
                    c.email AS meta,
                    g.gallery_id AS sort_id
                FROM gallery g
                JOIN client c ON g.client_id = c.client_id
                WHERE g.photographer_id = $1
                UNION ALL
                SELECT 
                    'Review: ' || COALESCE(r.comment, 'New review') AS title,
                    c.email AS meta,
                    r.review_id AS sort_id
                FROM review r
                JOIN gallery g ON r.gallery_id = g.gallery_id
                JOIN client c ON g.client_id = c.client_id
                WHERE g.photographer_id = $1
            ) act
            ORDER BY sort_id DESC
            LIMIT 5;
        `, [photographerId]);

        res.render('clients', {
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName,
            clients: paginatedClients,
            totalClientsCount,
            activities: activityQuery.rows || [],
            filters: {
                tab,
                search: req.query.search || '',
                sessionType: req.query.sessionType || '',
                paymentStatus: req.query.paymentStatus || ''
            },
            pagination: {
                page: currentPage,
                totalPages
            }
        });
    } catch (err) {
        console.error('Ошибка загрузки страницы клиентов:', err);
        res.status(500).send('Ошибка загрузки списка клиентов');
    }
});

app.post('/clients/create', requirePhotographer, async (req, res) => {
    const { first_name, last_name, email, phone, session_type, session_date } = req.body;
    const photographerId = req.session.user.id;
    const cleanEmail = (email || '').trim();
    const cleanPhone = (phone || '').trim() || null;

    if (!cleanEmail) return res.redirect('/clients');

    try {
        let clientRes = await db.query('SELECT client_id FROM client WHERE email = $1', [cleanEmail]);
        let clientId;

        if (clientRes.rows.length > 0) {
            clientId = clientRes.rows[0].client_id;
            if (cleanPhone) {
                await db.query('UPDATE client SET phone = COALESCE($1, phone) WHERE client_id = $2', [cleanPhone, clientId]);
            }
        } else {
            try {
                const inserted = await db.query(
                    `INSERT INTO client (email, password_hash, phone, first_name, last_name) 
                     VALUES ($1, 'placeholder', $2, $3, $4) RETURNING client_id`,
                    [cleanEmail, cleanPhone, (first_name || '').trim() || null, (last_name || '').trim() || null]
                );
                clientId = inserted.rows[0].client_id;
            } catch (colErr) {
                const inserted = await db.query(
                    `INSERT INTO client (email, password_hash, phone) 
                     VALUES ($1, 'placeholder', $2) RETURNING client_id`,
                    [cleanEmail, cleanPhone]
                );
                clientId = inserted.rows[0].client_id;
            }
        }

        const accessLink = 'gal_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
        const expiryDate = session_date || new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0];
        const galleryTitle = `${session_type || 'Portrait'} Session`;

        await db.query(
            `INSERT INTO gallery (photographer_id, client_id, title, status, access_link, access_expires_at) 
             VALUES ($1, $2, $3, 'draft', $4, $5)`,
            [photographerId, clientId, galleryTitle, accessLink, expiryDate]
        );

        res.redirect('/clients');
    } catch (err) {
        console.error('Ошибка добавления клиента:', err);
        res.status(500).send('Не удалось добавить клиента');
    }
});

app.post('/clients/:clientId/toggle-status', requirePhotographer, async (req, res) => {
    const { clientId } = req.params;
    const photographerId = req.session.user.id;

    try {
        const galRes = await db.query(
            'SELECT gallery_id, status FROM gallery WHERE client_id = $1 AND photographer_id = $2 ORDER BY gallery_id DESC LIMIT 1',
            [clientId, photographerId]
        );

        if (galRes.rows.length > 0) {
            const current = galRes.rows[0];
            const nextStatus = current.status === 'delivered' ? 'draft' : 'delivered';
            await db.query('UPDATE gallery SET status = $1 WHERE gallery_id = $2', [nextStatus, current.gallery_id]);
        }

        res.redirect('/clients');
    } catch (err) {
        console.error('Ошибка обновления статуса клиента:', err);
        res.status(500).send('Ошибка обновления статуса');
    }
});

// Панель администратора
app.get('/admin', requireAdmin, async (req, res) => {
    const activeTab = ['overview', 'complaints', 'offers'].includes(req.query.tab)
        ? req.query.tab
        : 'overview';

    try {
        const [photographersCountRes, clientsCountRes, galleriesCountRes] = await Promise.all([
            db.query('SELECT COUNT(*)::int AS cnt FROM photographer'),
            db.query('SELECT COUNT(*)::int AS cnt FROM client'),
            db.query('SELECT COUNT(*)::int AS cnt FROM gallery')
        ]);

        const photographersCount = photographersCountRes.rows[0]?.cnt || 0;
        const clientsCount = clientsCountRes.rows[0]?.cnt || 0;
        const totalUsersCount = photographersCount + clientsCount;
        const galleriesCount = galleriesCountRes.rows[0]?.cnt || 0;

        let complaints = [];
        try {
            const complaintsRes = await db.query(`
                SELECT *
                FROM complaint
                ORDER BY 1 DESC
                LIMIT 100
            `);
            complaints = complaintsRes.rows.map((row) => ({
                senderId: row.sender_id ?? row.client_author_id ?? row.photographer_author_id ?? row.author_id ?? '—',
                targetId: row.target_id ?? row.client_target_id ?? row.photographer_target_id ?? row.defendant_id ?? '—',
                reason: row.reason ?? row.category ?? '—',
                message: row.message ?? row.text ?? row.description ?? '—',
                adminComment: row.admin_comment ?? row.comment ?? row.resolution ?? '—',
                status: row.status ?? 'На рассмотрении'
            }));
        } catch (complaintErr) {
            // Если в БД нет таблицы complaint, не роняем страницу — оставляем пустой список
            complaints = [];
        }

        return res.render('admin', {
            firstName: req.session.user.firstName || 'System',
            lastName: req.session.user.lastName || 'Admin',
            activeTab,
            stats: {
                totalUsers: totalUsersCount,
                photographers: photographersCount,
                clients: clientsCount,
                galleries: galleriesCount
            },
            complaints
        });
    } catch (err) {
        console.error('Ошибка загрузки админ-панели:', err);
        return res.status(500).send('Ошибка загрузки панели администратора');
    }
});
// 1. Страница настроек
app.get('/settings', requirePhotographer, async (req, res) => {
    try {
        // Загружаем категории
        const categoriesRes = await db.query(
            'SELECT * FROM category WHERE photographer_id = $1 ORDER BY category_id ASC',
            [req.session.user.id]
        );

        // Загружаем услуги (без JOIN, так как в БД нет связи category_id)
        const servicesRes = await db.query(
            'SELECT * FROM service WHERE photographer_id = $1 ORDER BY service_id DESC',
            [req.session.user.id]
        );

        res.render('settings', {
            categories: categoriesRes.rows || [],
            services: servicesRes.rows || [],
            firstName: req.session.user.firstName,
            lastName: req.session.user.lastName
        });
    } catch (err) {
        console.error('Ошибка загрузки настроек:', err);
        res.status(500).send('Ошибка сервера');
    }
});

// 2. Добавление категории (Типы съемок)
app.post('/settings/category/add', requirePhotographer, async (req, res) => {
    const { title, description } = req.body;
    if (!title || title.trim() === '') return res.redirect('/settings');

    try {
        await db.query(
            'INSERT INTO category (photographer_id, title, description) VALUES ($1, $2, $3)',
            [req.session.user.id, title.trim(), description ? description.trim() : null]
        );
        res.redirect('/settings');
    } catch (err) {
        console.error('Ошибка добавления категории:', err);
        res.status(500).send('Ошибка добавления');
    }
});

// 3. Удаление категории
app.post('/settings/category/:id/delete', requirePhotographer, async (req, res) => {
    try {
        await db.query(
            'DELETE FROM category WHERE category_id = $1 AND photographer_id = $2',
            [req.params.id, req.session.user.id]
        );
        res.redirect('/settings');
    } catch (err) {
        console.error('Ошибка удаления категории:', err);
        res.status(500).send('Ошибка удаления');
    }
});

// 4. Добавление услуги (без привязки к категории)
app.post('/settings/service/add', requirePhotographer, async (req, res) => {
    const { title, price, duration_minutes, description } = req.body;
    if (!title || title.trim() === '') return res.redirect('/settings');

    try {
        await db.query(
            `INSERT INTO service (photographer_id, title, price, duration_minutes, description) 
             VALUES ($1, $2, $3, $4, $5)`,
            [
                req.session.user.id, 
                title.trim(), 
                price ? parseFloat(price) : null, 
                duration_minutes ? parseInt(duration_minutes) : null, 
                description ? description.trim() : null
            ]
        );
        res.redirect('/settings');
    } catch (err) {
        console.error('Ошибка добавления услуги:', err);
        res.status(500).send('Ошибка добавления услуги');
    }
});

// 5. Удаление услуги
app.post('/settings/service/:id/delete', requirePhotographer, async (req, res) => {
    try {
        await db.query(
            'DELETE FROM service WHERE service_id = $1 AND photographer_id = $2',
            [req.params.id, req.session.user.id]
        );
        res.redirect('/settings');
    } catch (err) {
        console.error('Ошибка удаления услуги:', err);
        res.status(500).send('Ошибка удаления услуги');
    }
});

// ЗАЯВКА НА ФОТОСЕССИЮ: Открытие формы
app.get('/application/:photographerId', async (req, res) => {
    const photographerId = Number(req.params.photographerId);

    if (!Number.isInteger(photographerId) || photographerId <= 0) {
        return res.status(400).send('Некорректный ID фотографа');
    }

    try {
        // Получаем фотографа
        const photographerResult = await db.query(
            `SELECT photographer_id, first_name, last_name, email
             FROM photographer
             WHERE photographer_id = $1`,
            [photographerId]
        );

        if (photographerResult.rows.length === 0) {
            return res.status(404).send('Фотограф не найден');
        }

        // Получаем типы съёмок этого фотографа
        const categoriesResult = await db.query(
            `SELECT category_id, title, description
             FROM category
             WHERE photographer_id = $1
             ORDER BY category_id ASC`,
            [photographerId]
        );

        res.render('application', {
            photographer: photographerResult.rows[0],
            photographerId,
            categories: categoriesResult.rows || []
        });

    } catch (err) {
        console.error('Ошибка открытия формы заявки:', err);
        res.status(500).send('Ошибка загрузки формы заявки');
    }
});

app.listen(PORT, () => {
    console.log(`Server started on port ${PORT}`);
});