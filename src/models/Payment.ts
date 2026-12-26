// @ts-nocheck
import mongoose from "mongoose";
const paymentSchema = new mongoose.Schema({
  transactionId: { type: String, required: true, unique: true, index: true },
  orders: [{ type: mongoose.Schema.Types.ObjectId, ref: "Order" }],
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  amount: { type: Number, required: true },
  method: { type: String, enum: ["COD", "SSLCommerz"], required: true },
  status: { type: String, enum: ["Paid", "Unpaid", "Failed", "Cancelled", "Refunded"], default: "Unpaid", index: true },
  gatewayTransactionId: { type: String, default: "" },
  rawResponse: { type: mongoose.Schema.Types.Mixed, default: null }
}, { timestamps: true });
export default mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
