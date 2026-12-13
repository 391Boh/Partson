# Доступність PartsON для ШІ, 12.12.2026

Зміни підготовлено локально; на partson.shop їх не публікували. Початковий сторонній звіт показував 2/3, але назви його трьох критеріїв і непройденого пункту не надано. Його оцінку 3/3 ще не перевірено й не замінено власною шкалою.

## Виявлено до змін

- `/robots.txt`, `/llms.txt`, `/llms-full.txt` уже відповідали HTTP 200 локально й на partson.shop. Текстові довідники вже мали правильний Content-Type та canonical URL у вмісті.
- У серверному HTML головної та `/groups` JSON-LD розбирався без помилок. Наявні WebSite, Organization, AutoPartsStore, FAQPage на головній; CollectionPage та BreadcrumbList — у довіднику груп. Публічні сторінки дозволяли індексацію.
- У `<head>` не було посилань на ШІ-довідники; у їхніх HTTP-заголовках не було canonical і взаємних посилань.
- Тестові HTTP-запити до живої головної з User-Agent OAI-SearchBot, ChatGPT-User, Claude-SearchBot та PerplexityBot отримали 200 із H1 і JSON-LD. Це перевірка доступу з цими заголовками, а не підтвердження відвідування справжніми ботами з їхніх IP.

## Що змінено

- Спільні посилання на `/llms.txt` (`rel="describedby"`) та `/llms-full.txt` (`rel="help"`) додано в серверний `<head>`. Вони описують сайт і не оголошують довідник альтернативною версією кожної товарної сторінки.
- Довідники повертають HTTP Link із власним canonical та пов'язаним довідником, а також Content-Language для англомовного тексту. Загальний helper залишається сумісним із перевірочним файлом IndexNow: той не отримує сторонніх canonical або мовних позначок.
- Телефон і адресу взято зі спільних констант сайту. Додано посилання на robots.txt, редакційну політику й автора, часову зону магазину.
- Claude-SearchBot і Claude-User отримали явні правила доступу до публічного вмісту. Обмеження для службових API, health-check та пошукових URL повторені в їхній групі; наявні обмеження частоти й фото для навчальних роботів залишено.

## Перевірки

Пройдено `scripts/test-ai-discovery.mjs`, IndexNow input, site-url та stylesheet-startup regressions, TypeScript, ESLint змінених файлів, production compilation та `git diff --check`.

На production-preview перевірено GET і HEAD обох довідників: HTTP 200, UTF-8 plain text, canonical та пов'язаний документ. На головній і `/groups` є обидва посилання в `<head>`, правильні canonical, валідний JSON-LD; помилок браузера немає. Нові посилання не спричиняють фонових запитів до довідників під час завантаження сторінки.

Сирі результати: `output/ai-discovery/before.json`, `pages-before.json`, `live-bot-access.json`, `production-after.json`.

Відтворення unit-перевірки: `node scripts/test-ai-discovery.mjs`. Вона також включена до `npm test`.

## Джерела правил ботів

- [OpenAI: призначення OAI-SearchBot, ChatGPT-User та GPTBot](https://developers.openai.com/api/docs/bots).
- [Anthropic: ClaudeBot, Claude-SearchBot та Claude-User](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler).
- [Google: звичайні SEO-вимоги для генеративного пошуку, без спеціальної ШІ-схеми](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide).
