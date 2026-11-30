import mongoose, { Document, Schema, Types } from "mongoose";

export interface IMobileSearchSection extends Document {
  subCategory: Types.ObjectId;
  displayOrder: number;
  isActive: boolean;
  /** Internal unique slot ensures no more than two sections can be active concurrently. */
  activeSlot?: 0 | 1;
  createdAt: Date;
  updatedAt: Date;
}

const schema = new Schema<IMobileSearchSection>({
  subCategory: { type: Schema.Types.ObjectId, ref: "Category", required: true },
  displayOrder: { type: Number, required: true, min: 0, validate: Number.isInteger },
  isActive: { type: Boolean, default: true },
  activeSlot: { type: Number, enum: [0, 1] },
}, { timestamps: true });

schema.index({ subCategory: 1 }, { unique: true, name: "mobile_search_section_subcategory_unique" });
schema.index({ isActive: 1, displayOrder: 1 }, { name: "mobile_search_section_active_order" });
schema.index({ activeSlot: 1 }, { unique: true, partialFilterExpression: { activeSlot: { $gte: 0 } }, name: "mobile_search_section_active_slot_unique" });

export default mongoose.models.MobileSearchSection || mongoose.model<IMobileSearchSection>("MobileSearchSection", schema);
