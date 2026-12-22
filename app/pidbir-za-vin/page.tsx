import Link from "next/link";
import { buildPageMetadata } from "app/lib/seo-metadata";
import { safeJsonLd } from "app/lib/safe-json-ld";
import { getSiteUrl } from "app/lib/site-url";
import VinPageButton from "app/pidbir-za-vin/VinPageButton";

const PAGE_PATH = "/pidbir-za-vin";
const PAGE_TITLE = "Підбір запчастин за VIN-кодом";

const PAGE_DESCRIPTION = "Надішліть VIN-код і назву деталі — менеджер PartsON підбере оригінал та аналоги, перевірить сумісність, ціну й наявність. Самовивіз у Львові, доставка по Україні.";

export const metadata = buildPageMetadata({
  title: `${PAGE_TITLE} у Львові та по Україні`,
  description: PAGE_DESCRIPTION,
  canonicalPath: PAGE_PATH,
  keywords: [
    "запчастини по vin коду",
    "підбір запчастин за vin",
    "підбір запчастин по він коду",
    "запчастини за vin кодом львів",
    "автозапчастини за VIN-кодом",
  ],
});

const STEPS = [
  {
    title: "Знайдіть VIN",
    text: "17 символів у свідоцтві про реєстрацію (техпаспорті), на табличці в моторному відсіку, на стійці дверей або під лобовим склом з боку водія.",
  },
  {
    title: "Надішліть запит",
    text: "Вкажіть VIN, потрібну деталь і номер телефону. Реєстрація не потрібна.",
  },
  {
    title: "Отримайте варіанти",
    text: "Менеджер звірить оригінальний номер (OE) для вашої модифікації, запропонує оригінал і перевірені аналоги з ціною та наявністю.",
  },
  {
    title: "Заберіть або отримайте",
    text: "Самовивіз у магазині у Львові або доставка Новою Поштою по Україні.",
  },
];

const FAQ = [
  {
    question: "Навіщо підбирати запчастини за VIN, а не за моделлю?",
    answer:
      "Одна модель випускається з різними двигунами, коробками та гальмівними системами. VIN однозначно визначає модифікацію, тому за ним можна знайти саме ту деталь, що стоїть на вашому авто.",
  },
  {
    question: "Де знайти VIN-код автомобіля?",
    answer:
      "У свідоцтві про реєстрацію транспортного засобу, на заводській табличці в моторному відсіку чи на стійці дверей, а також під лобовим склом з боку водія. VIN має 17 латинських літер і цифр; літери I, O та Q у ньому не використовуються.",
  },
  {
    question: "Що, якщо потрібної деталі немає в наявності?",
    answer:
      "Менеджер запропонує аналог із наявності або повідомить строк поставки від постачальника, щоб ви могли обрати.",
  },
  {
    question: "Чи можна надіслати VIN у месенджер?",
    answer:
      "Так. Окрім форми на сайті, можна зателефонувати або написати в чат на сайті — менеджер підбере деталь так само.",
  },
];

export default function VinSelectionPage() {
  const siteUrl = getSiteUrl();
  const pageUrl = `${siteUrl}${PAGE_PATH}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${pageUrl}#page`,
        url: pageUrl,
        name: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
        inLanguage: "uk-UA",
        isPartOf: { "@id": `${siteUrl}#website` },
        mainEntity: { "@id": `${pageUrl}#service` },
      },
      {
        "@type": "Service",
        "@id": `${pageUrl}#service`,
        name: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
        url: pageUrl,
        areaServed: { "@type": "Country", name: "Україна" },
        provider: { "@id": `${siteUrl}#local-business` },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Головна", item: `${siteUrl}/` },
          { "@type": "ListItem", position: 2, name: PAGE_TITLE, item: pageUrl },
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: FAQ.map((item) => ({
          "@type": "Question",
          name: item.question,
          acceptedAnswer: { "@type": "Answer", text: item.answer },
        })),
      },
    ],
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-sky-50 to-white py-10 sm:py-16">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(jsonLd) }} />
      <article className="page-shell-inline max-w-4xl rounded-[26px] border border-sky-100 bg-white p-5 shadow-[0_20px_55px_rgba(15,78,130,0.09)] sm:p-8">
        <nav aria-label="Навігація" className="text-sm text-slate-500">
          <Link href="/" className="font-semibold text-sky-700 hover:underline">
            Головна
          </Link>
          <span aria-hidden="true"> / </span>
          <span>{PAGE_TITLE}</span>
        </nav>
        <p className="mt-5 text-xs font-black uppercase tracking-[0.18em] text-sky-700">Без реєстрації</p>
        <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">{PAGE_TITLE}</h1>
        <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">
          Надішліть VIN-код і назву потрібної деталі. Менеджер PartsON підбере оригінальну запчастину та аналоги
          саме для вашої модифікації, перевірить сумісність, ціну й наявність.
        </p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
          <VinPageButton />
          <Link
            href="/auto"
            className="inline-flex min-h-12 items-center justify-center rounded-[14px] border border-slate-200 px-5 text-[15px] font-bold text-slate-800 transition-colors hover:border-sky-200 hover:bg-sky-50"
          >
            Підібрати за маркою й моделлю
          </Link>
        </div>

        <section className="mt-10">
          <h2 className="text-xl font-black text-slate-950">Як працює підбір за VIN</h2>
          <ol className="mt-4 grid gap-3 sm:grid-cols-2">
            {STEPS.map((step, index) => (
              <li key={step.title} className="rounded-[18px] border border-slate-100 bg-slate-50/70 p-4">
                <p className="text-sm font-black text-sky-700">Крок {index + 1}</p>
                <h3 className="mt-1 text-base font-bold text-slate-950">{step.title}</h3>
                <p className="mt-1 text-[15px] leading-6 text-slate-600">{step.text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-10 space-y-3 text-[15px] leading-7 text-slate-700">
          <h2 className="text-xl font-black text-slate-950">Що ви отримаєте</h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Оригінальний номер деталі (OE) для вашого авто.</li>
            <li>Оригінал і аналоги різних виробників з цінами — щоб порівняти й обрати.</li>
            <li>Актуальну наявність у магазині у Львові або строк поставки.</li>
            <li>Перевірку сумісності перед оплатою, без ризику купити не ту деталь.</li>
          </ul>
          <p>
            Детальніше про те, коли варто брати оригінал, а коли аналог, — у статті{" "}
            <Link
              href="/blog/yak-pidibraty-zapchastynu-za-vin-kodom-oryhinal-chy-analoh"
              className="font-bold text-sky-700 underline"
            >
              «Як підібрати запчастину за VIN-кодом»
            </Link>
            .
          </p>
        </section>

        <section className="mt-10">
          <h2 className="text-xl font-black text-slate-950">Питання про підбір за VIN</h2>
          <div className="mt-4 space-y-3">
            {FAQ.map((item) => (
              <details key={item.question} className="rounded-[16px] border border-slate-100 bg-white p-4 open:bg-slate-50/70">
                <summary className="cursor-pointer text-[15px] font-bold text-slate-900">{item.question}</summary>
                <p className="mt-2 text-[15px] leading-7 text-slate-600">{item.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mt-10 rounded-[20px] bg-sky-50 p-5">
          <h2 className="text-lg font-black text-slate-950">Магазин PartsON у Львові</h2>
          <p className="mt-1 text-[15px] leading-7 text-slate-700">
            вул. Перфецького, 8 · Пн–Пт 08:00–19:00, Сб 08:00–18:00, Нд 08:00–16:00 ·{" "}
            <a href="tel:+380634211851" className="font-bold text-sky-700">
              +38 (063) 421-18-51
            </a>
          </p>
          <div className="mt-4">
            <VinPageButton label="Підібрати деталь за VIN" />
          </div>
        </section>
      </article>
    </div>
  );
}
