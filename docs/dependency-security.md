# Перевірка залежностей — 2 грудня 2026

Перевірений lock-файл містить Next.js 16.4.6, Sentry 10.78.0, body-parser 2.4.0, React 19.2.8 та сумісні транзитивні оновлення. ESLint-конфігурація й аналізатор збірки відповідають Next.js 16.4.x. Встановлюйте залежності через `npm ci` на Node.js 22.

Результат перевірки:

- `npm audit --omit=dev`: **0 вразливостей**.
- `npm audit`: **0 вразливостей**, включно з dev-залежностями.

Scoped overrides вимагають `glob >=14.0.6` для Sentry/rimraf та `minimatch >=11.0.8` для typescript-estree. У lock-файлі — glob 14.0.7 і minimatch 11.0.10. Глобальна заміна старих API minimatch не застосовується. Також оновлено fast-xml-parser 5.12.1, websocket-driver 0.8.3, terser і dev-залежності cross-spawn/ws у сумісних діапазонах. Основну версію Sentry не змінювали; `npm audit fix --force` не застосовували. Джерела: [glob](https://github.com/advisories/GHSA-qxr8-q827-836c), [minimatch](https://github.com/advisories/GHSA-c859-jr93-m5j4), [websocket-driver](https://github.com/advisories/GHSA-v674-7268-hvqh). Початковий production-аудит мав 8 попереджень, повний після першого оновлення — ще 2 dev-попередження; фінальні звіти обох областей чисті. Результат актуальний на момент перевірки й не є гарантією відсутності майбутніх advisory.

`npm run audit:production` входить до CI та завершується помилкою при moderate або серйозніших production-вразливостях. `npm audit fix --force` може запропонувати несумісний відкат ESLint-конфігурації; використовуйте перевірений lock-файл.

Dev-залежності потрібні для збірки: `npm ci --omit=dev` перед нею не встановить Tailwind CLI та інші інструменти.
