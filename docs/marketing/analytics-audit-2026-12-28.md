# Аудит аналітики GA4 / GTM / Google Ads / Meta pixel — 28.12.2026

Перевірено код (не контейнер GTM і не акаунти). Ядро: `app/lib/gtm.ts`
(dataLayer/gtag, consent, санітизація), `app/lib/meta-pixel.ts` (дзеркало в
Meta), `app/components/AnalyticsRuntime.tsx` (завантаження, банер, page_view),
`app/lib/marketing-attribution.ts` (UTM/gclid, делеговані кліки контактів).

Загальні механізми, які працюють правильно:

- Режим один: GTM або gtag, не обидва. Перед кожною ecommerce-подією
  `ecommerce: null`.
- Consent Mode v2 (advanced) задається в `<head>` до будь-якого тегу: усе
  `denied`, `wait_for_update: 500`, `ads_data_redaction`. Події йдуть у
  dataLayer, але cookies/рекламні сигнали вирішує consent.
- Персонал (адмін / `partson:analytics:disabled`) не потрапляє в аналітику.
- `page_location`/`page_title` у `page_view` очищені від `search=<VIN/телефон/email>`,
  `phone`, `email`, `vin`, `name`, `address`, токенів; referrer без query.
- `search_term` відкидається, якщо це телефон, email або VIN.

## Таблиця подій

| Подія | Статус | Де | Проблеми | Виправлення |
|---|---|---|---|---|
| view_item | OK | `ProductViewTracking.tsx` | — UAH, value, items з item_id/name/brand/price/quantity; ref-захист від повтору | — |
| view_item_list | OK | `catalog/CatalogResults.tsx`, `GroupCatalogCards.tsx`, `ManufacturerCatalogProducts.tsx` | `value` немає (GA4 не вимагає). Каталог шле лише нові позиції (без дублів при ре-рендері) | — |
| select_item | Частково | `ProductCard.tsx`, `Search.tsx` (підказки) | Режим «список» каталогу (`ProductListRow`) не шле select_item | Не змінено (потрібні нові пропси списку) |
| add_to_cart | **Було з помилками** | було: `ProductCard`, `ProductPageActions`; тепер: `CartContext.addToCart` | 1) у режимі «список» каталогу add_to_cart не надсилався зовсім; 2) у сітці подія летіла навіть коли додавання відхилено (перевищено залишок); 3) замовлення з чату в кошик не рахувалося; 4) ціна бралася з картки, а не з кошика (партнерська промо) | Єдине джерело в `CartContext.addToCart` через `app/lib/cart-analytics.ts`, поза state-updater (без подвійного виклику Strict Mode). Атрибуцію до списку GA4 бере з попереднього select_item/view_item_list |
| remove_from_cart | OK | `CartContext.tsx` | — | Перенесено в той самий helper |
| begin_checkout | OK | `Order.tsx` (кнопка) | — UAH, value = сума до оплати, coupon, discount по позиціях | — |
| add_shipping_info / add_payment_info | OK | `zamovl.tsx` | — | — |
| purchase | OK | `zamovl.tsx` | — `transaction_id = orderId`; захист sessionStorage + Firestore `ga4PurchaseTracked`; `/success` не перешле purchase при перезавантаженні; Meta `eventID=purchase_<id>` | — |
| search | OK (+Meta) | `Search.tsx` (`search`), `CatalogResults.tsx` (`view_search_results`) | У Meta pixel події Search не було | Дзеркало `Search` (лише очищений `search_string`) |
| generate_lead (дзвінок) | OK (+Meta) | `zvyaz.tsx` після запису в Firestore | У Meta не було Lead | Дзеркало `Lead` (`content_category = lead_type`) |
| VIN-запит | OK (+Meta) | `zvyaz.tsx` mode=`vin`: `lead_source=vin_request`, `lead_type=vin_selection` | VIN/телефон у параметри не потрапляють | Meta `Lead` |
| generate_lead (чат) | OK | `TelegramChat.tsx` після успішного повідомлення, раз за сесію | — | Meta `Lead` автоматично |
| Заявка на діагностику | **Немає події** | `app/inform/DiagnosticsConsultationForm.tsx` | Пише в `zvyaz`, але не шле `generate_lead` | Не змінено: файл у зоні паралельної роботи (`app/inform`). Додати `pushGenerateLeadEvent({ lead_source: "inform/diagnostics", lead_type: "diagnostics_request" })` після `addDoc` |
| tel: кліки | **Був дубль** | делегований слухач (`marketing-attribution.ts`) + вікно контактів (`Contact.tsx`) | Номер у вікні контактів слав два `contact_click` (`call` + `phone`) | `data-analytics-contact="manual"` на посиланні; назва методу уніфікована до `phone` |
| Telegram / Viber | OK (+Meta) | делегований слухач (`t.me`, `viber:`), кнопки вікна контактів | Кнопки бота додатково шлють `telegram_open` (інша назва, не дубль `contact_click`) | Meta `Contact` (крім карти) |
| WhatsApp | N/A | — | На сайті немає посилань WhatsApp | — |

## Що виправлено в коді

- `app/lib/cart-analytics.ts` (новий) — побудова add/remove_from_cart: UAH,
  числове `value` (округлення до копійок), повний items; null для 0 шт. або без ціни.
- `app/context/CartContext.tsx` — `addToCart` сам шле add_to_cart.
- `app/components/ProductCard.tsx`, `app/components/ProductPageActions.tsx` —
  прибрано власні add_to_cart (інакше було б подвійно).
- `app/components/Contact.tsx` — без дубля кліку по номеру, `contact_method=phone`.
- `app/lib/meta-pixel.ts`, `app/lib/gtm.ts` — дзеркала Meta `Search`, `Lead`,
  `Contact` без PII; лише за рекламної згоди (див. ризик нижче).
- `app/lib/gtm.ts` — у режимі gtag після кожного page_view
  `gtag('set', {page_location})`, щоб ecommerce/lead-хіти не несли
  `?search=<VIN/телефон>` з `document.location`.
- Тест `scripts/test-analytics-events.mjs` (unit suite).

## Що налаштувати в GTM / GA4 / Ads / Meta (вручну)

1. **GTM: page_location для всіх GA4-тегів.** У GTM-режимі GA4 Event теги
   беруть `document.location`, тому `?search=<VIN або телефон>` може потрапити
   в ecommerce/search-хіти. У Google tag (або в Event Settings Variable) задайте
   `page_location = {{DLV - page_location}}`. Або в GA4 Admin → Data streams →
   Redact data → увімкнути редагування email і query-параметрів `search,q,phone,email,vin`.
2. **GTM: тригер ecommerce** має містити `remove_from_cart|view_cart|add_shipping_info|add_payment_info`
   (за документацією вже є). `generate_lead` у GTM не додавати: його шле код напряму.
3. **GTM: тег для `contact_click`/`search`** з параметрами `contact_method`,
   `placement`, `contact_role`, `search_term`. Значення `call` більше не надсилається, лише `phone`.
4. **GA4 Key events:** `purchase`, `generate_lead`; за бажанням `contact_click`
   з умовою `contact_method = phone` (кліки з мобільного).
5. **Google Ads:** імпортувати з GA4 `purchase` (основна) і `generate_lead`
   (вторинна або основна для кампаній на заявки); перевірити, що конверсія
   «дзвінок із сайту» не задвоює `contact_click`.
6. **Meta Events Manager:** з'являться `Search`, `Lead`, `Contact`. Для
   оптимізації за заявками виберіть `Lead`. `Contact` — лише як вторинну.
7. Перевірити в GTM Preview / GA4 DebugView: один add_to_cart при додаванні у
   режимі «список» і «сітка», одна подія при кліку на номер у вікні контактів.

## Ризики, які варто врахувати (не змінювалось)

- **Meta pixel вмикається без згоди (opt-out):** до вибору в банері пікселю
  дозволено працювати (`isMetaPixelAllowed`). Для ЄС/GDPR так не можна. Для
  українського закону ризик менший, але це рішення варто переглянути юридично.
  Нові дзеркала Search/Lead/Contact діють за тим самим правилом.
- Meta pixel сам надсилає повну URL сторінки, зокрема `?search=`. Якщо
  в пошук вставили VIN або телефон, Meta їх отримає. Код сайту цього не
  контролює. Варіант: розпізнавати VIN або телефон у пошуку ще до переходу і
  вести на сторінку підбору за VIN без query.
- `select_item` відсутній у режимі «список» каталогу.

## Перевірено

- `node scripts/test-analytics-events.mjs` — OK.
- `node scripts/test-marketing-attribution.mjs` — OK.
- `npm run typecheck` — OK.
- `npm run lint`: у змінених файлах помилок немає. 4 помилки `no-explicit-any` лише в чужому
  тимчасовому `scripts/.tmp-plan1.ts`.
- Перевірки в браузері або GTM Preview не проводились.
