"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";

import ProductCard from "app/components/ProductCard";
import { useCart } from "app/context/CartContext";
import { findPartnerPromo, usePartnerPromos } from "app/lib/partner-promos-client";
import { buildProductImagePath } from "app/lib/product-image-path";
import { pushEcommerceEvent } from "app/lib/gtm";

// Group page products in the catalog's own card and grid. Prices, stock and
// photo URLs come from the server (catalog snapshot), so the cards and their
// photos are in the HTML — no client image batch or 1C wait after hydration.
const ImageModal = dynamic(() => import("app/components/ImageModal"), { ssr: false });

export type GroupCatalogCardItem = {
  code: string;
  article: string;
  name: string;
  producer: string;
  quantity: number;
  hasPhoto: boolean;
  priceEuro: number | null;
  priceUAH: number | null;
  promoPercent: number | null;
  imageSrc: string | null;
  href: string;
  group?: string;
  subGroup?: string;
  category?: string;
};

const EAGER_IMAGES = 4;

export default function GroupCatalogCards({
  items,
  euroRate,
  listName,
}: {
  items: GroupCatalogCardItem[];
  euroRate: number | null;
  listName: string;
}) {
  const { addToCart, cartItems, removeFromCart } = useCart();
  const partnerPromos = usePartnerPromos(items.length > 0);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [flippedCard, setFlippedCard] = useState<string | null>(null);
  const [selectedImage, setSelectedImage] = useState<{ src: string; code: string } | null>(null);
  const analyticsSentRef = useRef(false);

  const cartMap = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of cartItems) if (item.code) map[item.code] = (map[item.code] || 0) + item.quantity;
    return map;
  }, [cartItems]);

  const partnerPrice = useCallback(
    (item: GroupCatalogCardItem) => {
      const promo = findPartnerPromo(partnerPromos, [item.code, item.article]);
      if (!promo || !euroRate) return null;
      if (item.priceEuro != null && promo.euro >= item.priceEuro) return null;
      return promo.uah ?? Math.round(promo.euro * euroRate);
    },
    [euroRate, partnerPromos]
  );

  useEffect(() => {
    if (analyticsSentRef.current || items.length === 0) return;
    analyticsSentRef.current = true;
    pushEcommerceEvent("view_item_list", {
      currency: "UAH",
      item_list_id: "group_products",
      item_list_name: listName,
      items: items.slice(0, 24).map((item, index) => ({
        item_id: item.code || item.article,
        item_name: item.name || "Товар",
        ...(item.producer ? { item_brand: item.producer } : {}),
        ...(item.category ? { item_category: item.category } : {}),
        ...(item.group ? { item_category2: item.group } : {}),
        ...(item.subGroup ? { item_category3: item.subGroup } : {}),
        ...(item.article ? { item_variant: item.article } : {}),
        item_list_id: "group_products",
        item_list_name: listName,
        index,
        ...(item.priceUAH != null ? { price: item.priceUAH } : {}),
        quantity: 1,
      })),
    });
  }, [items, listName]);

  const handleQtyChange = useCallback(
    (code: string, delta: number) => {
      const maxQty = Math.max(1, items.find((item) => item.code === code)?.quantity || 1);
      setQuantities((current) => ({
        ...current,
        [code]: Math.min(Math.max(1, (current[code] ?? 1) + delta), maxQty),
      }));
    },
    [items]
  );

  const handleAddToCart = useCallback(
    (product: { code: string }) => {
      const item = items.find((entry) => entry.code === product.code);
      if (!item || item.priceUAH == null) return;
      const qtyToAdd = quantities[item.code] ?? 1;
      const inCart = cartMap[item.code] ?? 0;
      if (item.quantity > 0 && inCart + qtyToAdd > item.quantity) {
        window.alert(`Максимально доступно ${item.quantity} шт.`);
        return;
      }
      const promoUAH = partnerPrice(item);
      addToCart({
        code: item.code,
        article: item.article,
        name: item.name || "Товар",
        producer: item.producer || undefined,
        price: promoUAH ?? item.priceUAH,
        ...(promoUAH != null ? { originalPrice: item.priceUAH, isPromoPrice: true } : {}),
        quantity: qtyToAdd,
        maxQty: item.quantity ?? undefined,
        category: item.category || undefined,
        group: item.group || undefined,
        subGroup: item.subGroup || undefined,
      });
    },
    [addToCart, cartMap, items, partnerPrice, quantities]
  );

  const handleRequestPrice = useCallback((product: { code: string; name: string; article: string; producer: string }) => {
    const lines = ["Потрібна ціна на товар (за запитом)."];
    if (product.name?.trim()) lines.push(`Товар: ${product.name.trim()}`);
    if (product.article?.trim()) lines.push(`Артикул: ${product.article.trim()}`);
    if (product.code?.trim()) lines.push(`Код: ${product.code.trim()}`);
    if (product.producer?.trim()) lines.push(`Виробник: ${product.producer.trim()}`);
    window.dispatchEvent(new CustomEvent("openChatWithMessage", { detail: lines.join("\n") }));
  }, []);

  const handleFlip = useCallback((code: string) => {
    setFlippedCard((current) => (current === code ? null : code));
  }, []);

  const handleImageOpen = useCallback((code: string, article?: string) => {
    const src = buildProductImagePath(code, article);
    if (src) setSelectedImage({ src, code });
  }, []);

  return (
    <>
      <div className="catalog-results-grid group-catalog-grid grid w-full grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 lg:gap-4 xl:grid-cols-4">
        {items.map((item, index) => {
          const promoPriceUAH = partnerPrice(item);
          return (
            <div key={item.code} data-catalog-card="1" className="group-catalog-card min-w-0">
              <ProductCard
                item={item}
                productHref={item.href}
                qty={quantities[item.code] ?? 1}
                cartQty={cartMap[item.code] ?? 0}
                priceUAH={item.priceUAH}
                promoPriceUAH={promoPriceUAH}
                isPartner={Boolean(partnerPromos?.isPartner)}
                hasPromo={item.promoPercent != null}
                promoPercent={item.promoPercent}
                priceStatus={item.priceUAH != null ? "ready" : "request"}
                analyticsListId="group_products"
                analyticsListName={listName}
                analyticsIndex={index}
                imageLoadingMode={index < EAGER_IMAGES ? "eager" : "lazy"}
                imageFetchPriority={index === 0 ? "high" : "auto"}
                prefetchedImageSrc={item.imageSrc}
                batchImagePending={false}
                batchImageMissing={!item.hasPhoto}
                batchImageOnly={false}
                isFlipped={flippedCard === item.code}
                motionEnabled={false}
                onAddToCart={handleAddToCart}
                onRequestPrice={handleRequestPrice}
                onRemoveFromCart={removeFromCart}
                onQtyChange={handleQtyChange}
                onFlip={handleFlip}
                onImageOpen={handleImageOpen}
              />
            </div>
          );
        })}
      </div>
      {selectedImage ? (
        <ImageModal src={selectedImage.src} productCode={selectedImage.code} onClose={() => setSelectedImage(null)} />
      ) : null}
    </>
  );
}
