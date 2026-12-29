
'use strict';

// ==========================================
// Перемещение фотографий
// ==========================================

const grid = document.getElementById('sortable-photos');
const input = document.getElementById('photo-order');
const save = document.getElementById('save-order');

if (grid && input && save) {

    const update = () => {

        input.value = [...grid.children]
            .map(card => card.dataset.id)
            .join(',');

        save.disabled = false;

    };

    let dragged = null;

    grid.addEventListener('dragstart', event => {

        dragged = event.target.closest('[data-id]');

        if (!dragged) return;

        event.dataTransfer.setData(
            'text/plain',
            dragged.dataset.id
        );

        event.dataTransfer.effectAllowed = 'move';

    });

    grid.addEventListener('dragover', event => {

        if (dragged) {
            event.preventDefault();
        }

    });

    grid.addEventListener('drop', event => {

        if (!dragged) return;

        event.preventDefault();

        const target = event.target.closest('[data-id]');

        if (target && target !== dragged) {

            const items = [...grid.children];

            if (
                items.indexOf(target) >
                items.indexOf(dragged)
            ) {

                target.after(dragged);

            } else {

                target.before(dragged);

            }

            update();

        }

        dragged = null;

    });

    grid.addEventListener('dragend', () => {
        dragged = null;
    });

    grid.addEventListener('click', event => {

        const button = event.target.closest('[data-move]');

        if (!button) return;

        const card = button.closest('[data-id]');

        if (
            button.dataset.move === '-1' &&
            card.previousElementSibling
        ) {

            card.previousElementSibling.before(card);
            update();

        } else if (
            button.dataset.move === '1' &&
            card.nextElementSibling
        ) {

            card.nextElementSibling.after(card);
            update();

        }

    });

}


// ==========================================
// Загрузка фотографий без ограничения
// количества выбранных файлов
// ==========================================

const uploadForm = document.getElementById('portfolio-upload');

if (uploadForm) {

    const picker = uploadForm.elements.photos;

    const button = uploadForm.querySelector(
        'button[type="submit"]'
    );

    const feedback = document.getElementById(
        'upload-feedback'
    );

    const progress = document.getElementById(
        'upload-progress'
    );

    const MAX_FILE_SIZE = 10 * 1024 * 1024;

    const BATCH_SIZE = 5;

    let uploaded = 0;

    picker.addEventListener('change', () => {

        uploaded = 0;

        feedback.textContent = '';

        if (progress) {

            progress.value = 0;
            progress.hidden = true;

        }

    });

    uploadForm.addEventListener('submit', async event => {

        event.preventDefault();

        if (button.disabled) return;

        const files = Array.from(picker.files);

        if (!files.length) {

            feedback.textContent = 'Выберите фотографии.';
            return;

        }

        // Проверяем размер каждого файла

        const oversized = files.find(
            file => file.size > MAX_FILE_SIZE
        );

        if (oversized) {

            feedback.textContent =
                'Файл "' + oversized.name +
                '" превышает допустимый размер 10 МБ.';

            return;

        }

        const csrfToken = document.querySelector(
            'meta[name="csrf-token"]'
        ).content;

        button.disabled = true;
        picker.disabled = true;

        button.textContent = 'Загрузка фотографий...';

        if (progress) {

            progress.hidden = false;
            progress.max = files.length;
            progress.value = uploaded;

        }

        try {

            // Автоматически отправляем фотографии
            // небольшими партиями

            while (uploaded < files.length) {

                const batch = files.slice(
                    uploaded,
                    uploaded + BATCH_SIZE
                );

                const formData = new FormData();

                batch.forEach(file => {

                    formData.append('photos', file);

                });

                feedback.textContent =
                    'Загружено ' + uploaded +
                    ' из ' + files.length + ' фотографий';

                const response = await fetch(
                    uploadForm.action,
                    {
                        method: 'POST',

                        headers: {
                            'x-csrf-token': csrfToken
                        },

                        body: formData
                    }
                );

                const result = await response.json();

                if (!response.ok || !result.ok) {

                    throw new Error(
                        result.message ||
                        'Не удалось загрузить фотографии.'
                    );

                }

                uploaded += batch.length;

                if (progress) {
                    progress.value = uploaded;
                }

                feedback.textContent =
                    'Загружено ' + uploaded +
                    ' из ' + files.length + ' фотографий';

            }

            feedback.textContent =
                'Все фотографии успешно загружены!';

            window.location.reload();

        } catch (error) {

            feedback.textContent =
                'Загружено ' + uploaded +
                ' из ' + files.length +
                '. Ошибка: ' + error.message +
                ' Повторное нажатие продолжит загрузку.';

            button.disabled = false;

            picker.disabled = false;

            button.textContent = 'Продолжить загрузку';

        }

    });

}
