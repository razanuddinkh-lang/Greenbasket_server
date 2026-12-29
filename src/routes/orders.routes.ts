// @ts-nocheck
import { Router } from "express";
import crypto from "node:crypto";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import Payment from "../models/Payment.js";
import { requireAuth, allowRoles } from "../middleware/auth.js";
import { initializeSSL } from "../utils/sslcommerz.js";
import { notifyOrderCancelledByCustomer, notifyOrderPlaced, notifyOrderStatusChanged } from "../utils/orderNotifications.js";

const router = Router();
const orderNumber = () => `GB${Date.now().toString().slice(-8)}${crypto.randomBytes(2).toString("hex").toUpperCase()}`;

async function releaseInventory(reservations) {
  for (const reservation of reservations) {
    await Product.updateOne(
      { _id: reservation.productId },
      { $inc: { stock: reservation.quantity } }
    );
  }
}

async function reserveInventory(rows) {
  const reservations = [];
  try {
    for (const row of rows) {
      const result = await Product.updateOne(
        { _id: row.product._id, isActive: true, stock: { $gte: row.quantity } },
        { $inc: { stock: -row.quantity } }
      );
      if (result.modifiedCount !== 1) {
        throw Object.assign(
          new Error(`${row.product.name} no longer has enough stock. Refresh your basket and try again.`),
          { status: 409 }
        );
      }
      reservations.push({ productId: row.product._id, quantity: row.quantity });
    }
    return reservations;
  } catch (error) {
    await releaseInventory(reservations);
    throw error;
  }
}

router.post("/checkout", requireAuth, allowRoles("customer"), async (req, res, next) => {
  let reservations = [];
  let createdOrderIds = [];
  let createdPaymentId = null;

  try {
    const { items = [], deliveryAddress, paymentMethod = "cod" } = req.body;
    if (!Array.isArray(items) || !items.length) {
      return res.status(400).json({ message: "Your basket is empty." });
    }
    if (!deliveryAddress?.name?.trim() || !deliveryAddress?.phone?.trim() || !deliveryAddress?.address?.trim()) {
      return res.status(400).json({ message: "Complete your delivery name, contact number and address." });
    }
    if (!["cod", "sslcommerz"].includes(paymentMethod)) {
      return res.status(400).json({ message: "Choose a supported payment method." });
    }

    // Combine repeated product IDs so a modified client cannot bypass stock checks.
    const quantities = new Map();
    for (const row of items) {
      const productId = String(row?.productId || "");
      const quantity = Number(row?.quantity);
      if (!productId || !Number.isInteger(quantity) || quantity < 1) {
        return res.status(400).json({ message: "Invalid product quantity." });
      }
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }

    const productIds = [...quantities.keys()];
    const products = await Product.find({ _id: { $in: productIds }, isActive: true })
      .populate({ path: "store", match: { isActive: { $ne: false } }, select: "name" });
    if (products.length !== productIds.length) {
      return res.status(400).json({ message: "One or more products are unavailable. Refresh your basket." });
    }

    const grouped = new Map();
    const reservationRows = [];
    for (const product of products) {
      const supported = Array.isArray(product.paymentMethods) && product.paymentMethods.length ? product.paymentMethods : ["cod", "sslcommerz"];
      if (!supported.includes(paymentMethod)) {
        const allowedLabels = supported.map(method => method === "cod" ? "Cash on Delivery" : "Online Payment").join(" and ");
        return res.status(400).json({ message: `${product.name} is not available with the selected payment method. This product accepts ${allowedLabels}. Remove it from your basket or select a payment method supported by every product.` });
      }
      const quantity = quantities.get(product._id.toString());
      if (product.stock < quantity) {
        return res.status(409).json({ message: `Only ${product.stock} ${product.unit} available for ${product.name}.` });
      }
      if (!product.store?._id) {
        return res.status(409).json({ message: `${product.name} is not currently assigned to an active store.` });
      }
      reservationRows.push({ product, quantity });
      const storeId = product.store._id.toString();
      if (!grouped.has(storeId)) grouped.set(storeId, []);
      grouped.get(storeId).push({ product, quantity });
    }

    // SSLCOMMERZ v4 requires BDT payments between ৳10 and ৳500,000.
    const checkoutSubtotal = reservationRows.reduce((sum, row) => sum + Number(row.product.discountPrice ?? row.product.price) * row.quantity, 0);
    const checkoutDelivery = [...grouped.values()].reduce((delivery, rows) => {
      const storeSubtotal = rows.reduce(
        (sum, row) => sum + Number(row.product.discountPrice ?? row.product.price) * row.quantity,
        0
      );
      return delivery + (storeSubtotal >= 1500 ? 0 : 80);
    }, 0);
    const estimatedTotal = checkoutSubtotal + checkoutDelivery;
    if (paymentMethod === "sslcommerz" && (estimatedTotal < 10 || estimatedTotal > 500000)) {
      return res.status(400).json({ message: "SSLCommerz online payments must be between ৳10.00 and ৳500,000.00. Use Cash on Delivery for smaller or larger baskets." });
    }

    // Reserve stock atomically for both COD and online orders to prevent overselling.
    reservations = await reserveInventory(reservationRows);

    const createdOrders = [];
    let grandTotal = 0;
    for (const [storeId, rows] of grouped.entries()) {
      const orderItems = rows.map(({ product, quantity }) => ({
        product: product._id,
        name: product.name,
        image: product.image,
        unit: product.unit,
        price: product.discountPrice ?? product.price,
        quantity
      }));
      const subtotal = orderItems.reduce((sum, item) => sum + item.price * item.quantity, 0);
      const deliveryCharge = subtotal >= 1500 ? 0 : 80;
      const totalAmount = subtotal + deliveryCharge;
      grandTotal += totalAmount;
      const order = await Order.create({
        orderNumber: orderNumber(),
        customer: req.user._id,
        store: storeId,
        items: orderItems,
        subtotal,
        deliveryCharge,
        totalAmount,
        deliveryAddress,
        paymentMethod,
        paymentStatus: "Unpaid",
        status: paymentMethod === "cod" ? "Pending" : "Pending Payment",
        stockDeducted: true
      });
      createdOrders.push(order);
      createdOrderIds.push(order._id);
    }

    const transactionId = `GBTX${Date.now()}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const payment = await Payment.create({
      transactionId,
      orders: createdOrders.map(order => order._id),
      customer: req.user._id,
      amount: grandTotal,
      method: paymentMethod === "cod" ? "COD" : "SSLCommerz",
      status: "Unpaid"
    });
    createdPaymentId = payment._id;
    await Order.updateMany({ _id: { $in: createdOrderIds } }, { $set: { payment: payment._id } });

    if (paymentMethod === "cod") {
      await notifyOrderPlaced(createdOrders.map(order => order._id), { paymentReceived: false });
      return res.status(201).json({ message: "Order placed successfully.", orders: createdOrders, transactionId });
    }

    try {
      const apiBase = String(process.env.API_PUBLIC_URL || "").trim().replace(/\/$/, "");
      let apiBaseUrl;
      try { apiBaseUrl = new URL(apiBase); } catch { apiBaseUrl = null; }
      if (!apiBaseUrl || apiBaseUrl.protocol !== "https:" || ["localhost", "127.0.0.1", "::1"].includes(apiBaseUrl.hostname)) {
        throw new Error("SSLCommerz requires a publicly reachable HTTPS API_PUBLIC_URL for success, fail, cancel and IPN callbacks. For local testing, use an HTTPS tunnel URL and restart the API.");
      }
      const customer = req.user;
      const gateway = await initializeSSL({
        total_amount: grandTotal,
        currency: "BDT",
        tran_id: transactionId,
        success_url: `${apiBase}/api/payments/success`,
        fail_url: `${apiBase}/api/payments/fail`,
        cancel_url: `${apiBase}/api/payments/cancel`,
        ipn_url: `${apiBase}/api/payments/ipn`,
        product_name: "GreenBasket grocery order",
        product_category: "Groceries",
        product_profile: "general",
        shipping_method: "Courier",
        num_of_item: createdOrders.reduce((count, order) => count + order.items.length, 0),
        cus_name: String(deliveryAddress.name).slice(0, 50),
        cus_email: String(customer.email).slice(0, 50),
        cus_add1: String(deliveryAddress.address).slice(0, 50),
        cus_city: "Dhaka",
        cus_postcode: "1000",
        cus_country: "Bangladesh",
        cus_phone: String(deliveryAddress.phone).slice(0, 20),
        ship_name: String(deliveryAddress.name).slice(0, 50),
        ship_add1: String(deliveryAddress.address).slice(0, 50),
        ship_city: "Dhaka",
        ship_postcode: "1000",
        ship_country: "Bangladesh",
        value_a: createdOrders.map(order => order._id.toString()).join(","),
        value_b: customer._id.toString()
      });
      await Payment.updateOne(
        { _id: payment._id },
        { $set: { rawResponse: { sessionkey: gateway.sessionkey || "" } } }
      );
      return res.status(201).json({ paymentUrl: gateway.GatewayPageURL, transactionId, orders: createdOrders });
    } catch (gatewayError) {
      await Order.deleteMany({ _id: { $in: createdOrderIds } });
      await Payment.deleteOne({ _id: payment._id });
      await releaseInventory(reservations);
      reservations = [];
      createdOrderIds = [];
      createdPaymentId = null;
      return res.status(502).json({ message: gatewayError.message || "Could not start the SSLCommerz payment session." });
    }
  } catch (error) {
    if (createdOrderIds.length) await Order.deleteMany({ _id: { $in: createdOrderIds } }).catch(() => undefined);
    if (createdPaymentId) await Payment.deleteOne({ _id: createdPaymentId }).catch(() => undefined);
    if (reservations.length) await releaseInventory(reservations).catch(releaseError => console.error("Inventory rollback failed:", releaseError.message));
    next(error);
  }
});

router.get("/mine", requireAuth, allowRoles("customer"), async (req, res, next) => {
  try {
    const orders = await Order.find({ customer: req.user._id }).populate("store", "name").sort({ createdAt: -1 });
    res.json({ orders });
  } catch (error) { next(error); }
});

router.get("/manage", requireAuth, allowRoles("manager"), async (req, res, next) => {
  try {
    const orders = await Order.find({ store: req.user.store?._id || req.user.store })
      .populate("customer", "name email")
      .populate("store", "name")
      .sort({ createdAt: -1 });
    res.json({ orders });
  } catch (error) { next(error); }
});

async function reconcileCodPayment(paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment || payment.method !== "COD" || payment.status === "Paid") return;
  const linkedOrders = await Order.find({ payment: paymentId });
  const settled = linkedOrders.every(order => ["Delivered", "Cancelled"].includes(order.status));
  if (!settled) return;
  const delivered = linkedOrders.filter(order => order.status === "Delivered");
  if (!delivered.length) {
    payment.status = "Cancelled";
  } else {
    payment.status = "Paid";
    payment.amount = delivered.reduce((sum, order) => sum + order.totalAmount, 0);
  }
  await payment.save();
}

router.patch("/:id/status", requireAuth, allowRoles("manager"), async (req, res, next) => {
  try {
    const allowed = ["Pending", "Confirmed", "Processing", "Ready for Delivery", "Out for Delivery", "Delivered", "Cancelled"];
    if (!allowed.includes(req.body.status)) return res.status(400).json({ message: "Invalid order status." });
    const scope = { _id: req.params.id, store: req.user.store?._id || req.user.store };
    const current = await Order.findOne(scope);
    if (!current) return res.status(404).json({ message: "Order not found in your store." });
    if (["Delivered", "Cancelled"].includes(current.status)) {
      return res.status(400).json({ message: "This order is already closed and cannot be changed." });
    }
    if (req.body.status === "Cancelled" && current.paymentMethod === "sslcommerz") {
      return res.status(400).json({ message: "Online-payment orders must be cancelled through the payment session or handled by support." });
    }
    if (req.body.status === "Cancelled" && current.paymentStatus === "Paid") {
      return res.status(400).json({ message: "This order has been paid. A refund must be handled before cancellation." });
    }

    const update = { status: req.body.status };
    if (req.body.status === "Cancelled") update.stockDeducted = false;
    if (req.body.status === "Delivered" && current.paymentMethod === "cod") update.paymentStatus = "Paid";
    const previous = await Order.findOneAndUpdate(
      { ...scope, status: { $nin: ["Delivered", "Cancelled"] } },
      { $set: update },
      { new: false }
    );
    if (!previous) return res.status(409).json({ message: "The order was updated by another request. Refresh and try again." });

    if (req.body.status === "Cancelled" && previous.stockDeducted) {
      for (const item of previous.items) {
        await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
      }
    }
    const order = await Order.findById(previous._id).populate("customer", "name email").populate("store", "name");
    if (order.paymentMethod === "cod") await reconcileCodPayment(order.payment);
    if (previous.status !== req.body.status) await notifyOrderStatusChanged(previous._id, previous.status);
    res.json({ order, message: "Order status updated." });
  } catch (error) { next(error); }
});

router.patch("/:id/cancel", requireAuth, allowRoles("customer"), async (req, res, next) => {
  try {
    const previous = await Order.findOneAndUpdate(
      {
        _id: req.params.id,
        customer: req.user._id,
        paymentMethod: "cod",
        paymentStatus: "Unpaid",
        status: { $in: ["Pending", "Confirmed"] }
      },
      { $set: { status: "Cancelled", stockDeducted: false } },
      { new: false }
    );
    if (!previous) {
      const exists = await Order.exists({ _id: req.params.id, customer: req.user._id });
      if (!exists) return res.status(404).json({ message: "Order not found." });
      return res.status(400).json({ message: "This order can no longer be cancelled online." });
    }
    if (previous.stockDeducted) {
      for (const item of previous.items) {
        await Product.updateOne({ _id: item.product }, { $inc: { stock: item.quantity } });
      }
    }
    const order = await Order.findById(previous._id).populate("store", "name");
    await reconcileCodPayment(order.payment);
    await notifyOrderCancelledByCustomer(previous._id);
    res.json({ message: "Order cancelled.", order });
  } catch (error) { next(error); }
});
export default router;
