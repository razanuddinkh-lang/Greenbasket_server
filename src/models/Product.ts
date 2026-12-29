// @ts-nocheck
import mongoose from "mongoose";
const productSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  slug: { type: String, lowercase: true, trim: true },
  description: { type: String, default: "", maxlength: 2400 },
  image: { type: String, required: true },
  images: [{ type: String }],
  category: { type: String, required: true, trim: true, index: true },
  unit: { type: String, required: true, trim: true },
  price: { type: Number, required: true, min: 0.01 },
  discountPrice: { type: Number, default: null, min: 0 },
  stock: { type: Number, default: 0, min: 0 },
  paymentMethods: { type: [{ type: String, enum: ["cod", "sslcommerz"] }], default: ["cod", "sslcommerz"], validate: { validator: value => Array.isArray(value) && value.length > 0, message: "Select at least one payment method." } },
  store: { type: mongoose.Schema.Types.ObjectId, ref: "Store", required: true, index: true },
  isActive: { type: Boolean, default: true, index: true },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true }
}, { timestamps: true });
productSchema.index({ name: "text", description: "text", category: "text" });
export default mongoose.models.Product || mongoose.model("Product", productSchema);
