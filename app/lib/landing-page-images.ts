import { HOME_ARRIVAL_IMAGES } from "app/generated/home-arrival-images";

export const homeImage = {
  url: "/storefront/photos/bg/store-4-v2.webp",
  width: 1360,
  height: 1020,
  alt: "Моторні оливи в магазині автозапчастин PartsON у Львові",
};

export const partnershipImage = {
  url: "/images/partnership-workshop-v1.webp",
  width: 1920,
  height: 720,
  alt: "Автозапчастини для СТО та автомагазинів — партнерська програма PartsON",
};

export const arrivalPhotos = [
  { code: "РТ-00004897", alt: "Набір торцевих головок Alloid Base на 47 предметів" },
  { code: "РТ-00003312", alt: "Поліроль для пластику VOIN з аплікатором" },
  { code: "РТ-00004117", alt: "Автомобільний компресор Ураган з автостопом" },
].map(({ code, alt }) => {
  const { src, width, height } = HOME_ARRIVAL_IMAGES[code];
  return { url: src, width, height, alt };
});
