/**
 * Official 2026 price lists, stored in the public `menu` bucket.
 * BEACH_ONLY_2026.pdf exists too but stays hidden until beach-only memberships
 * are offered (2027).
 */
export interface PriceList {
  id: string;
  title: string;
  description: string;
  path: string;
}

export const PRICE_LISTS: readonly PriceList[] = [
  {
    id: "clubhouse-only",
    title: "Clubhouse Only",
    description: "2026 prices: pack for one, pack for two and additional person.",
    path: "CLUBHOUSE_ONLY_2026.pdf",
  },
  {
    id: "clubhouse-and-beach",
    title: "Clubhouse & Beach",
    description: "2026 prices: pack for one, pack for two and additional person.",
    path: "BEACH_AND_CLUBHOUSE_2026.pdf",
  },
];

const PRICE_LIST_BUCKET = "menu";

export function priceListUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  return `${base}/storage/v1/object/public/${PRICE_LIST_BUCKET}/${encodeURIComponent(path)}`;
}
