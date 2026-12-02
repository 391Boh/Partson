export const PRODUCT_GALLERY_SELECTION_EVENT = "partson:product-gallery-selection";

export type ProductGallerySelectionDetail = {
  code: string;
  imageUrl: string | null;
};

// The page's current photo list per product (main photo first), published by
// ProductGallery so the photo viewer opened from the main image can show and
// page through every photo, not just the one that was clicked.
const galleryPhotos = new Map<string, string[]>();

export const publishProductGalleryPhotos = (code: string, urls: string[]) => {
  const key = code.trim();
  if (key) galleryPhotos.set(key, urls.filter(Boolean));
};

export const readProductGalleryPhotos = (code: string) => galleryPhotos.get(code.trim()) ?? [];
