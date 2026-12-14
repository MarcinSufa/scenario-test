export interface Brand {
  brandName?: string;
  logo?: string;
  themeCss?: string;
}
export function loadBrand(json: string | undefined): Brand;
