import mongoose, { Types } from "mongoose";
import Category from "../models/Category";
import MobileSearchSection from "../models/MobileSearchSection";
import Product from "../models/Product";

const validationError = (message: string, statusCode = 400) => Object.assign(new Error(message), { statusCode });
type SectionInput = { subCategoryId: string; displayOrder?: number; isActive?: boolean };

const normalize = (input: unknown): SectionInput => {
  if (!input || typeof input !== "object") throw validationError("Section configuration is invalid.");
  const value = input as Record<string, unknown>;
  const subCategoryId = String(value.subCategoryId ?? "");
  if (!mongoose.isValidObjectId(subCategoryId)) throw validationError("A valid subcategory is required.");
  if (value.displayOrder !== undefined && (!Number.isInteger(Number(value.displayOrder)) || Number(value.displayOrder) < 0)) throw validationError("Display order must be a non-negative integer.");
  if (value.isActive !== undefined && typeof value.isActive !== "boolean") throw validationError("Active status must be a boolean.");
  return { subCategoryId, ...(value.displayOrder === undefined ? {} : { displayOrder: Number(value.displayOrder) }), ...(value.isActive === undefined ? {} : { isActive: value.isActive }) };
};

const ensureSubcategory = async (id: string) => {
  const category = await Category.findOne({ _id: id, parentCategory: { $ne: null }, isActive: true }).select("_id parentCategory").lean() as { _id: Types.ObjectId; parentCategory: Types.ObjectId } | null;
  if (!category) throw validationError("Mobile search sections must reference an existing subcategory.");
  const parent = await Category.exists({ _id: category.parentCategory, parentCategory: null, isActive: true });
  if (!parent) throw validationError("The subcategory must belong to a main category.");
};

const setActive = async (doc: InstanceType<typeof MobileSearchSection>, active: boolean) => {
  if (!active) {
    doc.isActive = false;
    doc.activeSlot = undefined;
    await doc.save();
    return;
  }
  if (doc.isActive && doc.activeSlot !== undefined) return;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const occupied = await MobileSearchSection.find({ isActive: true }).select("activeSlot").lean() as Array<{ activeSlot?: number }>;
    if (occupied.length >= 2) throw validationError("Only two mobile search sections can be active at a time.", 409);
    const slots = new Set(occupied.map((item) => item.activeSlot).filter((slot): slot is number => slot === 0 || slot === 1));
    const free = ([0, 1] as const).find((slot) => !slots.has(slot));
    if (free === undefined) throw validationError("Only two mobile search sections can be active at a time.", 409);
    doc.isActive = true;
    doc.activeSlot = free;
    try { await doc.save(); return; }
    catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      if ((error as { keyPattern?: { activeSlot?: number } }).keyPattern?.activeSlot !== 1) {
        throw validationError("This subcategory already has a mobile search section.", 409);
      }
      if (attempt === 1) throw validationError("Only two mobile search sections can be active at a time.", 409);
    }
  }
};

export const getAdminMobileSearchSections = async () => {
  const [sections, subcategories] = await Promise.all([
    MobileSearchSection.find({}).sort({ displayOrder: 1, _id: 1 }).populate({ path: "subCategory", select: "name image isActive parentCategory", populate: { path: "parentCategory", select: "name isActive" } }).lean(),
    Category.find({ parentCategory: { $ne: null }, isActive: true }).select("_id name image isActive parentCategory").populate("parentCategory", "name isActive").sort({ name: 1 }).lean(),
  ]);
  return { sections, subcategories };
};

export const createMobileSearchSection = async (input: unknown) => {
  const value = normalize(input);
  await ensureSubcategory(value.subCategoryId);
  if (await MobileSearchSection.exists({ subCategory: value.subCategoryId })) throw validationError("This subcategory already has a mobile search section.", 409);
  const doc = new MobileSearchSection({ subCategory: value.subCategoryId, displayOrder: value.displayOrder ?? await MobileSearchSection.countDocuments(), isActive: false });
  await setActive(doc, value.isActive ?? true);
  return getAdminMobileSearchSections();
};

export const updateMobileSearchSection = async (id: string, input: unknown) => {
  if (!mongoose.isValidObjectId(id)) throw validationError("Invalid mobile search section.");
  const value = normalize(input);
  const doc = await MobileSearchSection.findById(id);
  if (!doc) throw validationError("Mobile search section not found.", 404);
  if (doc.subCategory.toString() !== value.subCategoryId) {
    await ensureSubcategory(value.subCategoryId);
    if (await MobileSearchSection.exists({ subCategory: value.subCategoryId, _id: { $ne: id } })) throw validationError("This subcategory already has a mobile search section.", 409);
    doc.subCategory = new Types.ObjectId(value.subCategoryId);
  }
  if (value.displayOrder !== undefined) doc.displayOrder = value.displayOrder;
  await setActive(doc, value.isActive ?? doc.isActive);
  return getAdminMobileSearchSections();
};

export const setMobileSearchSectionStatus = async (id: string, isActive: unknown) => {
  if (!mongoose.isValidObjectId(id) || typeof isActive !== "boolean") throw validationError("A valid section and active status are required.");
  const doc = await MobileSearchSection.findById(id);
  if (!doc) throw validationError("Mobile search section not found.", 404);
  await setActive(doc, isActive);
  return getAdminMobileSearchSections();
};

export const reorderMobileSearchSections = async (input: unknown) => {
  if (!Array.isArray(input) || input.some((id) => !mongoose.isValidObjectId(String(id)))) throw validationError("Provide an ordered list of valid section IDs.");
  const ids = input.map(String);
  if (new Set(ids).size !== ids.length) throw validationError("A section can only appear once in the order.");
  const existing = await MobileSearchSection.find({}).select("_id").lean() as Array<{ _id: Types.ObjectId }>;
  if (ids.length !== existing.length || existing.some((item) => !ids.includes(item._id.toString()))) throw validationError("The order must include every configured mobile search section.");
  await Promise.all(ids.map((id, displayOrder) => MobileSearchSection.updateOne({ _id: id }, { $set: { displayOrder } })));
  return getAdminMobileSearchSections();
};

export const deleteMobileSearchSection = async (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw validationError("Invalid mobile search section.");
  const removed = await MobileSearchSection.findByIdAndDelete(id);
  if (!removed) throw validationError("Mobile search section not found.", 404);
  await MobileSearchSection.updateMany({ displayOrder: { $gt: removed.displayOrder } }, { $inc: { displayOrder: -1 } });
  return getAdminMobileSearchSections();
};

export const getPublicMobileSearchSections = async () => {
  const configs = await MobileSearchSection.find({ isActive: true }).sort({ displayOrder: 1, _id: 1 }).limit(2).populate({ path: "subCategory", select: "_id name image isActive parentCategory", populate: { path: "parentCategory", select: "_id name isActive" } }).lean();
  const resolved = await Promise.all(configs.flatMap((config) => {
    const sub = config.subCategory as unknown as { _id: Types.ObjectId; name: string; image?: string; isActive: boolean; parentCategory?: { _id: Types.ObjectId; name: string; isActive: boolean } } | null;
    if (!sub?.isActive || !sub.parentCategory?.isActive) return [];
    const filter = { subCategory: sub._id, category: sub.parentCategory._id, isActive: true, variants: { $elemMatch: { isActive: true, stock: { $gt: 0 } } } };
    return [Product.find(filter).select("name description image variants rating reviews category subCategory createdAt").sort({ createdAt: -1, _id: -1 }).limit(3).lean().then((products) => products.length ? ({
      _id: String(config._id), subCategoryId: String(sub._id), subCategoryName: sub.name,
      categoryId: String(sub.parentCategory!._id), categoryName: sub.parentCategory!.name,
      displayOrder: config.displayOrder, products,
    }) : null)];
  }));
  return resolved.filter((section): section is NonNullable<typeof section> => section !== null);
};
