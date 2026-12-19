// One source for the visible homepage answers and their structured data.
export const HOME_FAQ = [
  {
    topic: "selection",
    question: "Як знайти запчастини для свого авто?",
    answer: "Виберіть марку, модель і модифікацію авто. Якщо знаєте артикул деталі, введіть його в поле пошуку й звірте виробника.",
    link: { href: "/auto", label: "Вибрати марку авто" },
  },
  {
    topic: "payment",
    question: "Чи можна оплатити при отриманні?",
    answer: "Так, якщо доступна післяплата. Ви можете оглянути посилку й оплатити її у відділенні Нової пошти або кур’єру.",
    link: { href: "/inform/payment", label: "Способи оплати" },
  },
  {
    topic: "pickup",
    question: "Де забрати замовлення у Львові?",
    answer: "У магазині PartsON на вул. Перфецького, 8 у Львові. Перед виїздом уточніть у менеджера, чи готове замовлення.",
    link: { href: "/inform/location", label: "Адреса й графік роботи" },
  },
  {
    topic: "delivery",
    question: "Скільки триває доставка по Україні?",
    answer: "Нова пошта зазвичай доставляє запчастини за 1–2 робочі дні після відправлення. Точний строк залежить від міста.",
    link: { href: "/inform/delivery", label: "Умови доставки" },
  },
] as const;

export const HOME_FAQ_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  inLanguage: "uk-UA",
  mainEntity: HOME_FAQ.map(({ question, answer }) => ({
    "@type": "Question",
    name: question,
    acceptedAnswer: { "@type": "Answer", text: answer },
  })),
};
