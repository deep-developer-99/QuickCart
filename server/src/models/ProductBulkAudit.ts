import mongoose, { Schema, Types } from "mongoose";

const outcomeSchema = new Schema({
  productId: { type: Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ["updated", "skipped", "failed"], required: true },
  message: { type: String, maxlength: 500 },
}, { _id: false });

const productBulkAuditSchema = new Schema({
  actorId: { type: Schema.Types.ObjectId, required: true, index: true },
  actorRole: { type: String, enum: ["admin", "vendor"], required: true },
  vendorId: { type: Schema.Types.ObjectId, index: true },
  action: { type: String, enum: ["stock", "activation", "authorization", "mixed"], required: true },
  approvalHash: { type: String, required: true },
  status: { type: String, enum: ["applying", "completed", "partial", "failed"], required: true },
  totals: {
    requested: { type: Number, required: true },
    updated: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
  },
  authorizationReference: { type: String, maxlength: 240 },
  inventoryEvidenceReferences: [{ type: String, maxlength: 240 }],
  outcomes: { type: [outcomeSchema], default: [] },
}, { timestamps: true, autoIndex: false });

const ProductBulkAudit = mongoose.models.ProductBulkAudit || mongoose.model("ProductBulkAudit", productBulkAuditSchema);
export default ProductBulkAudit;
