// Zero is a known backorder. Missing stock in carts from earlier versions
// is unknown. Both use the same control limit as the product page.
export function cartQuantityLimit(item: { maxQty?: number }) {
  return item.maxQty && item.maxQty > 0 ? Math.max(1, Math.trunc(item.maxQty)) : 99;
}
