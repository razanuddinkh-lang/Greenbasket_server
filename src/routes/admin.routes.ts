// @ts-nocheck
import { Router } from "express";
import mongoose from "mongoose";
import User from "../models/User.js";
import Store from "../models/Store.js";
import Payment from "../models/Payment.js";
import { requireAuth, allowRoles } from "../middleware/auth.js";
import { sslConfig } from "../utils/sslcommerz.js";

const router = Router();
router.use(requireAuth, allowRoles("admin"));

router.get("/managers", async (_req, res, next) => {
  try {
    const managers = await User.find({ role: "manager" })
      .select("name email photoURL emailVerified isActive managerVerificationStatus managerVerifiedAt managerReviewedAt createdAt store")
      .populate("store", "name slug address isActive")
      .sort({ createdAt: -1 })
      .lean();
    res.json({ managers: managers.map(manager => ({
      ...manager,
      managerVerificationStatus: !manager.managerVerificationStatus || manager.managerVerificationStatus === "not_required" ? "pending" : manager.managerVerificationStatus
    })) });
  } catch (error) { next(error); }
});

router.patch("/managers/:id/verification", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid manager ID." });
    const decision = req.body.status;
    if (!["approved", "rejected"].includes(decision)) return res.status(400).json({ message: "Choose approved or rejected." });
    const manager = await User.findOne({ _id: req.params.id, role: "manager" });
    if (!manager) return res.status(404).json({ message: "Store Manager not found." });
    if (decision === "approved" && manager.emailVerified !== true) {
      return res.status(409).json({
        code: "MANAGER_EMAIL_UNVERIFIED",
        message: "This manager cannot be approved until they verify their email address.",
      });
    }
    manager.managerVerificationStatus = decision;
    manager.managerReviewedAt = new Date();
    manager.managerReviewedBy = req.user._id;
    manager.managerVerifiedAt = decision === "approved" ? manager.managerReviewedAt : null;
    manager.managerVerifiedBy = decision === "approved" ? req.user._id : null;
    manager.isActive = decision === "approved";
    await manager.save();
    if (manager.store) await Store.updateOne({ _id: manager.store, manager: manager._id }, { $set: { isActive: decision === "approved" } });
    await manager.populate("store", "name slug address isActive");
    res.json({ manager, message: decision === "approved" ? "Manager verified and activated successfully." : "Manager application rejected." });
  } catch (error) { next(error); }
});

router.patch("/managers/:id/status", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid manager ID." });
    if (typeof req.body.isActive !== "boolean") return res.status(400).json({ message: "isActive must be true or false." });
    const manager = await User.findOne({ _id: req.params.id, role: "manager" });
    if (!manager) return res.status(404).json({ message: "Manager not found." });
    const verification = manager.managerVerificationStatus && manager.managerVerificationStatus !== "not_required" ? manager.managerVerificationStatus : "pending";
    if (verification !== "approved") return res.status(409).json({ message: "Only an approved Store Manager can be activated or deactivated. Verify the application first." });
    manager.isActive = req.body.isActive;
    await manager.save();
    if (manager.store) await Store.updateOne({ _id: manager.store, manager: manager._id }, { $set: { isActive: req.body.isActive } });
    await manager.populate("store", "name slug address isActive");
    res.json({ manager, message: req.body.isActive ? "Manager account activated." : "Manager account deactivated." });
  } catch (error) { next(error); }
});

router.get("/integrations", async (_req, res) => {
  const ssl = sslConfig();
  let publicUrlIsHttps = false;
  try { publicUrlIsHttps = new URL(process.env.API_PUBLIC_URL || "").protocol === "https:"; } catch { publicUrlIsHttps = false; }
  res.json({ integrations: {
    sslcommerz: {
      mode: ssl.mode,
      storeIdConfigured: Boolean(ssl.storeId),
      storePasswordConfigured: Boolean(ssl.storePassword),
      credentialsPresent: ssl.configured,
      apiPublicUrlIsHttps: publicUrlIsHttps,
      note: "Credential authenticity is confirmed by SSLCommerz during the payment-session request; this screen never displays or tests a secret password."
    },
    gemini: {
      apiKeyConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      model: process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      fallbackModels: [...new Set([
        ...String(process.env.GEMINI_FALLBACK_MODELS || "").split(/[\s,]+/).map(value => value.trim()).filter(Boolean),
        "gemini-3.5-flash-lite",
        "gemini-3.8-flash"
      ].filter(model => model && model !== (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite")))]
    },
    cloudinary: { configured: Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) }
  } });
});

router.get("/transactions", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status && req.query.status !== "all") filter.status = req.query.status;
    const docs = await Payment.find(filter).populate("customer", "name email").populate("orders", "orderNumber").sort({ createdAt: -1 }).limit(200);
    const transactions = docs.map(payment => ({
      _id: payment._id, transactionId: payment.transactionId,
      orderNumber: payment.orders.map(order => order.orderNumber).join(", "),
      customerName: payment.customer?.name || "Customer", amount: payment.amount,
      status: payment.status, createdAt: payment.createdAt, method: payment.method
    }));
    res.json({ transactions });
  } catch (error) { next(error); }
});

export default router;
