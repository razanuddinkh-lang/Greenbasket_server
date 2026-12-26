// @ts-nocheck
import { Router } from "express";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import Store from "../models/Store.js";
import { requireAuth, allowRoles } from "../middleware/auth.js";
const router = Router();
const slugify = s => s.toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/(^-|-$)/g,"");

router.get("/", async (req, res, next) => {
  try {
    const searchTerm = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 80) : "";
    const category = typeof req.query.category === "string" ? req.query.category : "";
    const sort = typeof req.query.sort === "string" ? req.query.sort : "newest";
    const escapedSearch = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(40, Math.max(1, Number(req.query.limit) || 12));
    const filter = { isActive: true };
    if (category && category !== "All") filter.category = category;
    if (sort === "discount") filter.discountPrice = { $ne: null };
    if (escapedSearch) filter.$or = [ { name: { $regex: escapedSearch, $options: "i" } }, { description: { $regex: escapedSearch, $options: "i" } }, { category: { $regex: escapedSearch, $options: "i" } } ];
    const activeStoreIds = await Store.find({ isActive: { $ne: false } }).distinct("_id");
    filter.store = { $in: activeStoreIds };
    const sortMap = { newest: { createdAt: -1 }, popular: { createdAt: -1 }, "price-low": { price: 1 }, "price-high": { price: -1 }, discount: { discountPrice: 1, createdAt: -1 } };
    const [products, total, categories] = await Promise.all([
      Product.find(filter).populate("store", "name slug address").sort(sortMap[sort] || sortMap.newest).skip((page - 1) * limit).limit(limit),
      Product.countDocuments(filter), Product.distinct("category", { isActive: true, store: { $in: activeStoreIds } })
    ]);
    res.json({ products, categories: categories.sort(), pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (error) { next(error); }
});

router.get("/mine", requireAuth, allowRoles("manager"), async (req, res, next) => {
  try { const products = await Product.find({ store: req.user.store?._id || req.user.store, isActive: true }).populate("store", "name").sort({ createdAt: -1 }); res.json({ products }); }
  catch (error) { next(error); }
});

router.get("/:id", async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: "Product not found." });
    const product = await Product.findOne({ _id: req.params.id, isActive: true }).populate({ path: "store", match: { isActive: { $ne: false } }, select: "name slug address" });
    if (product && !product.store) return res.status(404).json({ message: "Product not found." });
    if (!product) return res.status(404).json({ message: "Product not found." });
    res.json({ product });
  } catch (error) { next(error); }
});

router.post("/", requireAuth, allowRoles("manager", "admin"), async (req, res, next) => {
  try {
    const { name, description = "", image, category, unit, price, discountPrice = null, stock = 0, paymentMethods = ["cod", "sslcommerz"] } = req.body;
    if (!name || !image || !category || !unit || !(Number(price) > 0)) return res.status(400).json({ message: "Name, uploaded product image, category, unit and a valid price are required." });
    if (typeof image !== "string" || !/^https:\/\//i.test(image)) return res.status(400).json({ message: "Upload a product image from your device before saving the product." });
    let storeId = req.user.role === "manager" ? (req.user.store?._id || req.user.store) : req.body.store;
    if (req.user.role === "admin" && !storeId) return res.status(400).json({ message: "Choose a store for this product." });
    const store = await Store.findOne({ _id: storeId, ...(req.user.role === "manager" ? { manager: req.user._id } : {}) });
    if (!store) return res.status(400).json({ message: "Your assigned store could not be found." });
    if (discountPrice !== null && discountPrice !== "" && (Number(discountPrice) < 0 || Number(discountPrice) >= Number(price))) return res.status(400).json({ message: "Discounted price must be lower than regular price." });
    const allowedMethods = ["cod", "sslcommerz"];
    const selectedMethods = [...new Set(Array.isArray(paymentMethods) ? paymentMethods : [])].filter(method => allowedMethods.includes(method));
    if (!selectedMethods.length || selectedMethods.length !== new Set(paymentMethods || []).size) return res.status(400).json({ message: "Choose Cash on Delivery, Online Payment, or both." });
    const product = await Product.create({ name: name.trim(), slug: slugify(name), description, image, category, unit, price: Number(price), discountPrice: discountPrice === null || discountPrice === "" ? null : Number(discountPrice), stock: Math.max(0, Number(stock) || 0), paymentMethods: selectedMethods, store: store._id, createdBy: req.user._id });
    await product.populate("store", "name slug"); res.status(201).json({ product, message: "Product added successfully." });
  } catch (error) { next(error); }
});

router.patch("/:id", requireAuth, allowRoles("manager", "admin"), async (req, res, next) => {
  try {
    const filter = { _id: req.params.id, ...(req.user.role === "manager" ? { store: req.user.store?._id || req.user.store } : {}) };
    const product = await Product.findOne(filter);
    if (!product) return res.status(404).json({ message: "Product not found in your store." });
    const fields = ["name","description","image","category","unit","price","discountPrice","stock","paymentMethods"];
    for (const key of fields) if (req.body[key] !== undefined) product[key] = req.body[key];
    if (req.body.image !== undefined && (typeof req.body.image !== "string" || !/^https:\/\//i.test(req.body.image))) {
      return res.status(400).json({ message: "Upload a product image from your device before saving the product." });
    }
    if (req.body.paymentMethods !== undefined) {
      const allowedMethods = ["cod", "sslcommerz"];
      const selectedMethods = [...new Set(Array.isArray(req.body.paymentMethods) ? req.body.paymentMethods : [])].filter(method => allowedMethods.includes(method));
      if (!selectedMethods.length || selectedMethods.length !== new Set(req.body.paymentMethods || []).size) return res.status(400).json({ message: "Choose Cash on Delivery, Online Payment, or both." });
      product.paymentMethods = selectedMethods;
    }
    if (product.discountPrice !== null && product.discountPrice !== undefined && Number(product.discountPrice) >= Number(product.price)) return res.status(400).json({ message: "Discounted price must be lower than regular price." });
    await product.save(); await product.populate("store", "name"); res.json({ product, message: "Product updated." });
  } catch (error) { next(error); }
});

router.delete("/:id", requireAuth, allowRoles("manager", "admin"), async (req, res, next) => {
  try {
    const filter = { _id: req.params.id, ...(req.user.role === "manager" ? { store: req.user.store?._id || req.user.store } : {}) };
    const product = await Product.findOneAndUpdate(filter, { isActive: false }, { new: true });
    if (!product) return res.status(404).json({ message: "Product not found in your store." });
    res.json({ message: "Product removed." });
  } catch (error) { next(error); }
});
export default router;
