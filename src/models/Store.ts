// @ts-nocheck
import mongoose from "mongoose";
const storeSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  slug: { type: String, required: true, unique: true, lowercase: true },
  address: { type: String, default: "Bangladesh" },
  manager: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  isActive: { type: Boolean, default: true }
}, { timestamps: true });
export default mongoose.models.Store || mongoose.model("Store", storeSchema);
