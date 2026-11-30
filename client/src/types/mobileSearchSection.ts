export interface MobileSearchCategory {
  _id: string;
  name: string;
  image?: string;
  isActive: boolean;
  parentCategory: { _id: string; name: string; isActive: boolean };
}

export interface AdminMobileSearchSection {
  _id: string;
  subCategory: MobileSearchCategory | null;
  displayOrder: number;
  isActive: boolean;
}

export interface AdminMobileSearchData {
  subcategories: MobileSearchCategory[];
  sections: AdminMobileSearchSection[];
}
