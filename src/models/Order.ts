// @ts-nocheck
import mongoose from "mongoose";
const orderItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
  name: { type: String, required: true }, image: { type: String, default: "" }, unit: { type: String, default: "piece" },
  price: { type: Number, required: true }, quantity: { type: Number, required: true, min: 1 }
}, { _id: false });
const orderSchema = new mongoose.Schema({
  orderNumber: { type: String, required: true, unique: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  store: { type: mongoose.Schema.Types.ObjectId, ref: "Store", required: true, index: true },
  items: { type: [orderItemSchema], required: true },
  subtotal: { type: Number, required: true }, deliveryCharge: { type: Number, default: 80 }, totalAmount: { type: Number, required: true },
  deliveryAddress: { name: String, phone: String, address: String },
  paymentMethod: { type: String, enum: ["cod", "sslcommerz"], required: true },
  paymentStatus: { type: String, enum: ["Paid", "Unpaid", "Failed", "Refunded"], default: "Unpaid", index: true },
  status: { type: String, enum: ["Pending Payment", "Pending", "Confirmed", "Processing", "Ready for Delivery", "Out for Delivery", "Delivered", "Cancelled"], default: "Pending", index: true },
  payment: { type: mongoose.Schema.Types.ObjectId, ref: "Payment", default: null },
  stockDeducted: { type: Boolean, default: false }
}, { timestamps: true });
export default mongoose.models.Order || mongoose.model("Order", orderSchema);
