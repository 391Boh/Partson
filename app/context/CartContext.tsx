'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';

import CartAddedFeedback from "app/components/CartAddedFeedback";
import { CART_ADDED_EVENT, type CartAddedDetail } from "app/lib/cart-feedback";

import type { CatalogInvalidationDetail } from 'app/lib/catalog-client-cache';
import { cartQuantityLimit } from 'app/lib/cart-quantity';
import { pushEcommerceEvent } from 'app/lib/gtm';

interface CartItem {
  code: string;
  article: string;
  name: string;
  producer?: string;
  price: number;
  originalPrice?: number;
  isPromoPrice?: boolean;
  quantity: number;
  maxQty?: number;
  category?: string;
  group?: string;
  subGroup?: string;
}

interface CartContextType {
  cartItems: CartItem[];
  addToCart: (item: CartItem) => void;
  adjustCartQuantity: (code: string, delta: -1 | 1) => void;
  removeFromCart: (code: string) => void;
  undoAddToCart: (code: string, quantity: number) => void;
  getCartQuantity: () => number;
  clearCart: () => void;
}

function canAdjust(item: CartItem, delta: -1 | 1) {
  return delta > 0 ? item.quantity < cartQuantityLimit(item) : item.quantity > 1;
}

function trackQuantityChange(item: CartItem, delta: number) {
  const quantity = Math.abs(delta);
  pushEcommerceEvent(delta > 0 ? "add_to_cart" : "remove_from_cart", {
    currency: "UAH",
    value: item.price * quantity,
    items: [{
      item_id: item.code,
      item_name: item.name,
      ...(item.producer ? { item_brand: item.producer } : {}),
      ...(item.category ? { item_category: item.category } : {}),
      ...(item.group ? { item_category2: item.group } : {}),
      ...(item.subGroup ? { item_category3: item.subGroup } : {}),
      ...(item.article ? { item_variant: item.article } : {}),
      price: item.price,
      quantity,
    }],
  });
}

const CartContext = createContext<CartContextType | undefined>(undefined);

export const CartProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [cartItems, setCartItems] = useState<CartItem[]>([]);
  const [cartRestored, setCartRestored] = useState(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('cart');
      if (!stored) return;

      const parsed = JSON.parse(stored) as unknown;
      if (!Array.isArray(parsed)) {
        localStorage.removeItem('cart');
        return;
      }

      const hasStoredUser = Boolean(localStorage.getItem('user_id'));
      const normalized = parsed
        .filter((item): item is Partial<CartItem> => !!item && typeof item === 'object')
        .map((item) => ({
          code: typeof item.code === 'string' ? item.code : '',
          article: typeof item.article === 'string' ? item.article : '',
          name: typeof item.name === 'string' ? item.name : 'Товар',
          producer: typeof item.producer === 'string' ? item.producer : undefined,
          price:
            !hasStoredUser && item.isPromoPrice === true
              ? typeof item.originalPrice === 'number' && Number.isFinite(item.originalPrice)
                ? item.originalPrice
                : 0
              : typeof item.price === 'number' && Number.isFinite(item.price)
                ? item.price
                : 0,
          originalPrice:
            hasStoredUser &&
            typeof item.originalPrice === 'number' && Number.isFinite(item.originalPrice)
              ? item.originalPrice
              : undefined,
          isPromoPrice: hasStoredUser && item.isPromoPrice === true,
          quantity:
            typeof item.quantity === 'number' && Number.isFinite(item.quantity)
              ? Math.max(1, Math.trunc(item.quantity))
              : 1,
          maxQty: typeof item.maxQty === 'number' && Number.isSafeInteger(item.maxQty) && item.maxQty >= 0
            ? item.maxQty
            : undefined,
          category: typeof item.category === 'string' ? item.category : undefined,
          group: typeof item.group === 'string' ? item.group : undefined,
          subGroup: typeof item.subGroup === 'string' ? item.subGroup : undefined,
        }))
        .filter((item) => item.code && item.price > 0);

      setCartItems(normalized);
    } catch {
      try { localStorage.removeItem('cart'); } catch {}
    } finally {
      setCartRestored(true);
    }
  }, []);

  useEffect(() => {
    const handleAuthChange = (event: Event) => {
      const uid = (event as CustomEvent<{ uid?: string | null }>).detail?.uid;
      if (uid) return;

      setCartItems((previous) => {
        if (!previous.some((item) => item.isPromoPrice)) return previous;
        return previous.flatMap((item) => {
          if (!item.isPromoPrice) return [item];
          if (!item.originalPrice) return [];
          return [{
            ...item,
            price: item.originalPrice,
            originalPrice: undefined,
            isPromoPrice: false,
          }];
        });
      });
    };

    window.addEventListener('partson:authStateChange', handleAuthChange);
    return () => window.removeEventListener('partson:authStateChange', handleAuthChange);
  }, []);

  useEffect(() => {
    // Reuse stock confirmed by a catalog edit. Keep the buyer's selection
    // visible even if stock fell, so they can decide how to adjust it.
    const onCatalogUpdate = (event: Event) => {
      const detail = (event as CustomEvent<CatalogInvalidationDetail>).detail;
      const code = detail?.code?.trim().toLowerCase();
      const quantity = detail?.quantity;
      if (!code || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0) return;
      setCartItems(previous => {
        const index = previous.findIndex(item => item.code.trim().toLowerCase() === code);
        if (index < 0 || previous[index].maxQty === quantity) return previous;
        const next = [...previous];
        next[index] = { ...next[index], maxQty: quantity };
        return next;
      });
    };
    window.addEventListener('partson:catalog-invalidated', onCatalogUpdate);
    return () => window.removeEventListener('partson:catalog-invalidated', onCatalogUpdate);
  }, []);

  useEffect(() => {
    // Hydration starts with an empty server-compatible cart. Persist only
    // after restoration so that first effect cannot overwrite stored items.
    if (!cartRestored) return;
    try { localStorage.setItem('cart', JSON.stringify(cartItems)); } catch {}
  }, [cartItems, cartRestored]);

  const addToCart = useCallback((item: CartItem) => {
    setCartItems(prev => {
      const existing = prev.find(p => p.code === item.code);
      if (existing) {
        return prev.map(p =>
          p.code === item.code
            ? {
                ...p,
                ...item,
                quantity: p.quantity + item.quantity,
              }
            : p
        );
      } else {
        return [...prev, item];
      }
    });
    window.dispatchEvent(new CustomEvent<CartAddedDetail>(CART_ADDED_EVENT, { detail: item }));
  }, []);

  const adjustCartQuantity = useCallback((code: string, delta: -1 | 1) => {
    const current = cartItems.find(item => item.code === code);
    if (!current || !canAdjust(current, delta)) return;

    setCartItems(previous => previous.map(item =>
      item.code === code && canAdjust(item, delta)
        ? { ...item, quantity: item.quantity + delta }
        : item
    ));
    trackQuantityChange(current, delta);
  }, [cartItems]);

  const removeFromCart = useCallback((code: string) => {
    const removed = cartItems.find(p => p.code === code);
    if (removed) trackQuantityChange(removed, -removed.quantity);
    setCartItems(prev => prev.some(p => p.code === code) ? prev.filter(p => p.code !== code) : prev);
  }, [cartItems]);

  // Reverts one addToCart: takes back only the quantity that add contributed,
  // so an item already in the cart before it stays there.
  const undoAddToCart = useCallback((code: string, quantity: number) => {
    const current = cartItems.find(p => p.code === code);
    if (!current || quantity <= 0) return;
    trackQuantityChange(current, -Math.min(quantity, current.quantity));
    setCartItems(prev => prev.flatMap(p => {
      if (p.code !== code) return [p];
      const left = p.quantity - quantity;
      return left > 0 ? [{ ...p, quantity: left }] : [];
    }));
  }, [cartItems]);

  const getCartQuantity = useCallback(() => {
    return cartItems.reduce((total, item) => total + item.quantity, 0);
  }, [cartItems]);

  const clearCart = useCallback(() => {
    setCartItems(previous => previous.length ? [] : previous);
  }, []);

  const value = useMemo(() => ({
    cartItems, addToCart, adjustCartQuantity, removeFromCart, undoAddToCart, getCartQuantity, clearCart,
  }), [cartItems, addToCart, adjustCartQuantity, removeFromCart, undoAddToCart, getCartQuantity, clearCart]);

  return (
    <CartContext.Provider
      value={value}
    >
      {children}
      <CartAddedFeedback />
    </CartContext.Provider>
  );
};

export const useCart = () => {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
};
