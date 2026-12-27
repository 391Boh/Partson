<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# PartsON

Відповідай українською, якщо користувач не обрав іншу мову. Перед змінами
перевір `git status --short --branch`, переглянь наявні зміни в потрібних
файлах. Codex та Claude Code можуть працювати в одному дереві. Не перезаписуй
чужі правки чи знімки екрана. Перед передачею роботи звір стан повторно.

## Робоче середовище

- Node.js 22 (`.nvmrc`), npm ≥10, `npm ci` для чистого встановлення.
  Джерело команд — `package.json`. Next.js App Router, React, строгий TypeScript.
  Псевдоніми `app/*` і `@/*` ведуть до `./app/*` і `./*`.
- `npm run dev` запускає Next.js з Turbopack і спостереження за CSS.
  Перевір фактичну адресу в терміналі (типово localhost:3000). Для входу
  через Telegram використовуй `npm run dev:all` з Express (`server.js`,
  `AUTH_PORT`, типово 3001). Не запускай другий сервер поверх активного.
- Зразки параметрів — у `.env.example`. Не виводь значення з `.env.local`,
  токени, приватні ключі, дані покупців і вміст локальних дозволів агентів.
  Для звичайних перевірок використовуй локальні тести. Деплой, реальні платежі,
  синхронізація та записи в 1С потребують відповідного завдання користувача.

## Де шукати код

- Каталог `/katalog` → `app/api/catalog-page/route.ts` →
  `app/lib/catalog-server.ts` → `app/api/_lib/oneC.js`. Перевір ключі,
  терміни кешування й об'єднання одночасних запитів у відповідному шарі,
  зокрема в `app/lib/catalog-page-route-cache.ts`. Зберігай зіставлення
  полів 1С, артикули, фільтри й пагінацію. Пошуковий збіг не доводить сумісності.
- Компоненти за замовчуванням серверні. Додавай `"use client"` лише там, де
  потрібні браузерні API, стан чи події. Зберігай межі `server-only` та
  серверні перевірки доступу до партнерських цін і профілів. Скрипти на
  `tsx` можуть використовувати `scripts/preload.cjs` за зразком у package.json.
- Зображення товарів — `app/lib/product-image.ts`,
  `app/lib/product-image-batch-client.ts` і `app/components/ProductImageWithFallback.tsx`.
  Передбач відсутнє фото. Ціни, залишки й характеристики бери з реальних даних.
- Для змін у `/auto`, `/groups`, `/manufacturers`, `/product/[code]`
  звір URL, canonical, JSON-LD, відповідні sitemap і переходи в каталог.
  Перевір `app/layout.tsx`, сторінку маршруту й `app/lib/seo-copy.ts`.

## Інтерфейс магазину

- Прочитай `PRODUCT.md`, скористайся проєктною навичкою Impeccable для
  змін інтерфейсу. Раз за сесію отримай контекст для цільового файлу командою
  `.agents/skills/impeccable/scripts/impeccable context --target <file>`.
  Перевір результат у браузері на телефоні й десктопі. Збережи фірмовий стиль,
  українські написи, гривні, видимий фокус, зручні зони натискання, читабельні
  ціни та наявність. Для анімацій орієнтуйся на `/partnership`, перевір
  швидкодію, зупиняй невидимі ефекти.
- Tailwind v4 збирає `app/globals.css` окремо через `scripts/build-static-css.mjs`.
  Не імпортуй цей файл у layout і не редагуй згенерований `public/styles/`.
  Завантаження контролюють `app/layout.tsx` і `app/lib/critical-css.ts`.
  Для першого екрана перевір `CRITICAL_TARGETS` у `scripts/build-critical-css.mjs`,
  особливо компоненти з динамічним імпортом. Для відкладених секцій врахуй
  `whenFullStylesheetReady()` у `app/lib/full-stylesheet.ts`.

## Перевірка

- Обери тести за змінами з `scripts/test-suites.mjs` і `docs/testing.md`.
  `npm run test:prepare` готує стилі й відсутні тестові дані для чистої копії.
  `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:browser`
  доступні окремо. Повна послідовність CI — `npm run check` (включає мережевий
  аудит залежностей), потім `npm run build:compile`.
- `npm run build` потребує підготовлених знімків 1С. `npm run build:full`
  спочатку виконує живу синхронізацію. Для перевірки компіляції використовуй
  `npm run build:compile`. У звіті вкажи, що перевірено і що залишилося.
