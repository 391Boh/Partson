# Фото моделей авто

Картки на `/auto/[brand]` і шапка `/auto/[brand]/[model]` показують вирізане фото авто конкретного покоління (ракурс 3/4 спереду, прозоре тло, однакова лінія коліс). Фото є лише для моделей, до яких у каталозі є хоча б один товар.

## Джерело

Wikimedia Commons: фото під CC0, суспільним надбанням, CC BY і CC BY-SA. Ці ліцензії дозволяють комерційне використання, обробку й локальне зберігання. Файли з NC, ND або лише з GFDL відкидаються. Ключ API не потрібен.

Покоління визначається за категоріями Commons («Mercedes-Benz W205 (2014)», «Volkswagen Golf VII (2016)»). Код кузова, римський номер покоління й рік категорії мають збігатися з назвою з 1С. Рестайлінг і дорестайлінг розрізняються. Під фото на сторінці моделі показано автора й ліцензію: CC BY і CC BY-SA вимагають зазначати авторство, а вирізане фото є похідним твором.

Комерційні фотобанки авто з готовим ракурсом (imagin.studio, Evox та інші) потребують платного договору. Без погодження їх не підключено.

## Конвеєр

`app/lib/auto-model-images/`:
- `model-name.ts` — розбір назви з 1С: модель, покоління, коди кузова, рестайлінг.
- `wikimedia.ts` — пошук кандидатів і перевірка ліцензії. Запити йдуть послідовно з паузою й кешуються. Завантажуються файли лише з `upload.wikimedia.org`.
- `process.ts` — перевірка формату, розміру й пікселів, сегментація rembg (`isnet-general-use`) в окремому процесі Python, чистка маски. Далі контроль кадру: авто не обрізане, пропорції 3/4, без зайвих фрагментів. На завершення кадр 16:9 з полями 6–7% і WebP 480×270, 800×450 та 1200×675.
- `pipeline.ts` — один шлях для CLI й API. Публікація відбувається лише після запису всіх розмірів, тож збій не зачіпає чинне фото.
- `store.ts` — `manifest.json`, `public/*.webp`, `originals/`, `jobs/`, `reports/` у `AUTO_MODEL_IMAGES_DIR` (за замовчуванням `data/auto-model-images`, у git не потрапляє).
- `read.ts` — сторінки читають маніфест один раз на марку. Повторно файл читається лише після його зміни.

Статуси: `published` (на сайті); `review` (сумнівний збіг або кадр, на сайті не показується); `rejected`; `unpublished`. Ручні фото (`manual`) імпорт не замінює без `--force`.

## Команди

```bash
# один раз: rembg в окремому середовищі
python3 -m venv .venv-rembg && .venv-rembg/bin/pip install "rembg[cpu]"
export AUTO_MODEL_IMAGES_PYTHON=$PWD/.venv-rembg/bin/python

npm run auto:images -- --missing                       # усі моделі з товарами без фото
npm run auto:images -- --brand=BMW --dry-run           # лише пошук і звіт
npm run auto:images -- --brand=VOLKSWAGEN --model="Golf VII" --force
npm run auto:images -- --missing --resume              # продовжити після збою
npm run auto:images -- --manifest=data/auto-model-images.example.csv   # власні файли
npm run auto:images -- --reject="BMW::8er E31|AUDI::R8 II" --reason="вигляд ззаду"   # відхилити після перегляду
npm run auto:images -- --approve="KIA::Rio II|SEAT::Leon II" --reason="ручна перевірка"   # опублікувати review-записи після перегляду
npm run auto:images -- --brand=AUDI,BMW --retry-rejected   # шукати інші фото для відхилених (відхилені файли пропускаються)
npm run auto:images -- --backfill-variants             # додати відсутні розміри (800w) до чинних фото
```

Перед публікацією на сайті фото переглядаються вручну на контактних аркушах: інша модель чи покоління, вигляд ззаду або анфас, сторонні предмети, люди, написи, тюнінг і гоночні ліврей відхиляються.

Звіт зберігається у `data/auto-model-images/reports/import-<час>.json|csv`.

## API (лише для адміністратора: Bearer-токен Firebase)

```bash
curl -H "Authorization: Bearer $ID_TOKEN" https://<host>/api/admin/auto-model-images              # зведення
curl -H "Authorization: Bearer $ID_TOKEN" "https://<host>/api/admin/auto-model-images?key=BMW::3er%20V%20E9x"
curl -H "Authorization: Bearer $ID_TOKEN" -F key="BMW::3er V E9x" -F file=@e90.png -F author="Автор" -F license="CC BY 4.0" https://<host>/api/admin/auto-model-images
curl -H "Authorization: Bearer $ID_TOKEN" -H "content-type: application/json" -d '{"action":"import","brand":"BMW","missing":true}' https://<host>/api/admin/auto-model-images
curl -X PATCH -H "Authorization: Bearer $ID_TOKEN" -H "content-type: application/json" -d '{"key":"BMW::3er V E9x","action":"approve"}' https://<host>/api/admin/auto-model-images
curl -X DELETE -H "Authorization: Bearer $ID_TOKEN" "https://<host>/api/admin/auto-model-images?key=BMW::3er%20V%20E9x"
```

POST повертає `job.id`. Статус завдання доступний за запитом `GET ?job=<id>`. Обробка виконується окремим процесом `scripts/import-auto-model-images.ts`. Довільні URL сервер не завантажує.

## Продакшн

- `AUTO_MODEL_IMAGES_DIR=/var/www/partson-data/auto-model-images` у `.env.local` релізу (наступні релізи копіюють цей файл). Тека лежить поза релізами, тож деплой її не стирає.
- Сторінки марок і моделей оновлюються з ISR (до 6 год); зміни через API оновлюють їх одразу.
- Пакетну обробку виконувати локально, а на сервер копіювати готову теку (`rsync`). rembg на сервері не потрібен. Без нього завантаження через API приймає лише PNG чи WebP із прозорим тлом.
- За бажання nginx може віддавати `/auto-model-images/` напряму з `public/` цієї теки з `Cache-Control: immutable`.

## Коди кузова на Commons

Kia, SEAT, Lexus, Jeep, Toyota тощо Commons підписує кодами кузова («Kia Rio (JB)») або «Mk2». Імпорт зіставляє такий код із поколінням 1С за роками в назвах файлів категорії (≥55% у межах років покоління) і бере з неї лише файли цих років. Роки моделей беруться зі сторінки `/auto/<марка>` на `AUTO_MODEL_IMAGES_SITE_URL` (типово https://partson.shop); без років такі моделі лишаються без фото.

## Openverse і чисте вирізання фону

- `--source=openverse` шукає фото на Flickr через Openverse (лише CC0, PD, CC BY, CC BY-SA) для моделей, які ще не опубліковані. Генерацію визначає рік у назві або тегах фото в межах років 1С. Такі фото завжди потрапляють на перевірку (review). Анонімний доступ дає приблизно 10 пошуків на день: після 429 запуск зупиняється, продовжити можна з `--resume`.
- `AUTO_MODEL_IMAGES_SEG_MODEL=birefnet-general-lite` вирізає помітно чистіше, ніж isnet: прибирає людей і сусідні авто. Але на 8 ГБ RAM одне фото обробляється 30–120 с.
- `--recut=review [--keys="K|K"]` заново вирізає збережені оригінали записів у цьому статусі під тими самими іменами файлів. Опубліковані записи не змінюються.
