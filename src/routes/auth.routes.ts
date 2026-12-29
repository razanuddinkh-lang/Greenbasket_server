// @ts-nocheck
import { Router } from "express";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import User from "../models/User.js";
import Store from "../models/Store.js";
import { requireAuth } from "../middleware/auth.js";
import { createToken, safeUser } from "../utils/tokens.js";
import { escapeHtml, isSmtpConfigured, sendGreenBasketEmail } from "../utils/mailer.js";

const router = Router();
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordIsValid = (value) =>
  typeof value === "string" && value.length >= 8 && /[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value);
const slugify = (value) =>
  value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || `store-${Date.now()}`;
const normalizeOrigin = (value) => {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
};
const isLocalOrigin = (origin) => {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
};
const configuredFrontendOrigins = () =>
  [process.env.FRONTEND_URL, ...(process.env.CORS_ORIGINS || "").split(/[\s,]+/)]
    .map(normalizeOrigin)
    .filter(Boolean);
/**
 * Prefer the configured FRONTEND_URL, but recover from missing/localhost-only
 * configuration when a browser request arrives from an allowed frontend origin.
 * This keeps reset and verification emails pointing at the deployed site.
 */
const frontendUrl = (req) => {
  const isProduction = process.env.NODE_ENV === "production";
  const configured = normalizeOrigin(process.env.FRONTEND_URL);
  const requestOrigin = normalizeOrigin(req?.headers?.origin);
  const usableConfigured = configured && !(isProduction && isLocalOrigin(configured)) ? configured : null;
  if (usableConfigured) return usableConfigured;
  if (
    requestOrigin &&
    configuredFrontendOrigins().includes(requestOrigin) &&
    !(isProduction && isLocalOrigin(requestOrigin))
  ) {
    return requestOrigin;
  }
  return configured || "http://localhost:3000";
};
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

async function createManagerEmailVerification(user, req) {
  if (!isSmtpConfigured()) {
    throw new Error("Manager email verification is unavailable because SMTP is not configured. Add SMTP_HOST, SMTP_USER and SMTP_PASS to server/.env.");
  }

  const token = crypto.randomBytes(32).toString("hex");
  user.emailVerified = false;
  user.emailVerificationTokenHash = sha256(token);
  user.emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await user.save();

  const verifyUrl = `${frontendUrl(req)}/verify-email?token=${encodeURIComponent(token)}`;
  const safeName = escapeHtml(user.name);
  await sendGreenBasketEmail({
    to: user.email,
    subject: "Verify your GreenBasket Store Manager email",
    text: `Hello ${user.name},\n\nVerify your email address using this link within 24 hours:\n${verifyUrl}\n\nAfter email verification, an administrator will review your Store Manager application.\n\nIf you did not request this account, ignore this email.`,
    html: `<p>Hello ${safeName},</p><p>Please verify your email address within 24 hours.</p><p><a href="${verifyUrl}">Verify my email</a></p><p>After email verification, a GreenBasket administrator will review your Store Manager application.</p><p>If you did not request this account, you can ignore this email.</p>`,
  });
}

router.post("/register", async (req, res, next) => {
  let createdUser = null;
  let createdStore = null;

  try {
    const { name, email, password, photoURL = "", role = "customer", storeName = "" } = req.body;

    if (typeof name !== "string" || !name.trim() || typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ message: "Name, email and password are required." });
    }
    if (!emailPattern.test(email.trim())) return res.status(400).json({ message: "Enter a valid email address." });
    if (!passwordIsValid(password)) {
      return res.status(400).json({ message: "Password must be at least 8 characters and include uppercase, lowercase and a number." });
    }
    if (!["customer", "manager"].includes(role)) return res.status(400).json({ message: "Choose Customer or Store Manager." });
    if (role === "manager" && (typeof storeName !== "string" || !storeName.trim())) {
      return res.status(400).json({ message: "Store name is required for Store Manager registration." });
    }
    if (role === "manager" && !isSmtpConfigured()) {
      return res.status(503).json({ message: "Store Manager email verification is not configured. Configure Gmail/SMTP in server/.env before registering managers." });
    }

    const normalizedEmail = email.toLowerCase().trim();
    if (await User.findOne({ email: normalizedEmail })) {
      return res.status(409).json({ message: "An account with this email already exists." });
    }
    if (typeof photoURL !== "string" || (photoURL && !/^https:\/\//i.test(photoURL))) {
      return res.status(400).json({ message: "Upload a profile image from your device or leave the photo blank." });
    }

    createdUser = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(password, 12),
      photoURL,
      role,
      emailVerified: role === "manager" ? false : true,
      ...(role === "manager" ? { isActive: false, managerVerificationStatus: "pending" } : {}),
    });

    if (role === "manager") {
      const base = slugify(storeName);
      let slug = base;
      let suffix = 1;
      while (await Store.exists({ slug })) slug = `${base}-${++suffix}`;

      createdStore = await Store.create({
        name: storeName.trim(),
        slug,
        manager: createdUser._id,
        isActive: false,
      });
      createdUser.store = createdStore._id;
      await createdUser.save();
      await createManagerEmailVerification(createdUser, req);

      return res.status(201).json({
        code: "MANAGER_EMAIL_VERIFICATION_SENT",
        message: "Your Store Manager application has been created. Please verify your email using the link we sent. After that, an administrator must approve your application before you can access the manager dashboard.",
      });
    }

    return res.status(201).json({ message: "Account created successfully. Please sign in." });
  } catch (error) {
    // Avoid leaving a broken, unverifiable manager account when mail delivery fails.
    if (createdStore?._id) await Store.deleteOne({ _id: createdStore._id }).catch(() => undefined);
    if (createdUser?._id) await User.deleteOne({ _id: createdUser._id }).catch(() => undefined);
    next(error);
  }
});

router.post("/verify-manager-email", async (req, res, next) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if (!token) return res.status(400).json({ message: "Email verification token is missing." });

    const user = await User.findOne({
      role: "manager",
      emailVerificationTokenHash: sha256(token),
      emailVerificationExpires: { $gt: new Date() },
    }).select("+emailVerificationTokenHash +emailVerificationExpires");

    if (!user) {
      return res.status(400).json({ message: "This verification link is invalid or has expired. Request a new verification email." });
    }

    user.emailVerified = true;
    user.emailVerificationTokenHash = null;
    user.emailVerificationExpires = null;
    user.managerVerificationStatus = "pending";
    user.isActive = false;
    await user.save();

    return res.json({
      code: "MANAGER_EMAIL_VERIFIED",
      message: "Your email is verified. Your Store Manager application is now waiting for administrator approval.",
    });
  } catch (error) {
    next(error);
  }
});

router.post("/resend-manager-verification", async (req, res, next) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase().trim() : "";
    if (!emailPattern.test(email)) return res.status(400).json({ message: "Enter a valid email address." });
    if (!isSmtpConfigured()) {
      return res.status(503).json({ message: "Email delivery is not configured. Add SMTP settings to the server environment." });
    }

    const user = await User.findOne({ email, role: "manager" });
    if (user && user.emailVerified !== true && user.managerVerificationStatus !== "rejected") {
      await createManagerEmailVerification(user, req);
    }

    // Do not reveal whether the submitted address is registered.
    return res.json({ message: "If this address belongs to an unverified Store Manager application, a new verification email has been sent." });
  } catch (error) {
    next(error);
  }
});

router.post("/forgot-password", async (req, res, next) => {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase().trim() : "";
    if (!emailPattern.test(email)) return res.status(400).json({ message: "Enter a valid email address." });
    if (!isSmtpConfigured()) {
      return res.status(503).json({ message: "Password reset email is not configured. Add SMTP_HOST, SMTP_USER and SMTP_PASS to the API environment." });
    }

    const user = await User.findOne({ email }).select("+passwordResetTokenHash +passwordResetExpires");
    if (user) {
      const previousTokenHash = user.passwordResetTokenHash;
      const previousExpires = user.passwordResetExpires;
      const token = crypto.randomBytes(32).toString("hex");
      user.passwordResetTokenHash = sha256(token);
      user.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000);
      await user.save();

      const resetUrl = `${frontendUrl(req)}/reset-password?token=${encodeURIComponent(token)}`;
      const safeName = escapeHtml(user.name);
      try {
        await sendGreenBasketEmail({
          to: user.email,
          subject: "Reset your GreenBasket password",
          text: `Hello ${user.name},\n\nReset your password within 15 minutes:\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
          html: `<p>Hello ${safeName},</p><p>Use this link to reset your GreenBasket password. It expires in 15 minutes.</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`,
        });
      } catch (mailError) {
        // Do not leave a reset token saved when the email could not be delivered.
        user.passwordResetTokenHash = previousTokenHash;
        user.passwordResetExpires = previousExpires;
        await user.save().catch(() => undefined);
        console.error("[GreenBasket] Password reset email failed:", mailError);
        return res.status(502).json({ message: "We could not send the reset email right now. Please try again shortly." });
      }
    }

    return res.json({ message: "If an account exists for that email, password reset instructions have been sent." });
  } catch (error) {
    next(error);
  }
});

router.post("/reset-password", async (req, res, next) => {
  try {
    const { token, password } = req.body || {};
    if (typeof token !== "string" || !token || typeof password !== "string") {
      return res.status(400).json({ message: "A reset token and new password are required." });
    }
    if (!passwordIsValid(password)) {
      return res.status(400).json({ message: "Password must be at least 8 characters and include uppercase, lowercase and a number." });
    }

    const user = await User.findOne({
      passwordResetTokenHash: sha256(token),
      passwordResetExpires: { $gt: new Date() },
    }).select("+passwordResetTokenHash +passwordResetExpires");

    if (!user) return res.status(400).json({ message: "This reset link is invalid or has expired. Request a new one." });

    user.passwordHash = await bcrypt.hash(password, 12);
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    user.passwordResetTokenHash = null;
    user.passwordResetExpires = null;
    await user.save();

    return res.json({ message: "Your password has been changed. Please sign in again." });
  } catch (error) {
    next(error);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
      return res.status(400).json({ message: "Email and password are required." });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() })
      .select("+passwordHash")
      .populate("store");

    if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ message: "Email or password is incorrect." });
    }

    if (user.role === "manager" && user.emailVerified !== true) {
      return res.status(403).json({
        code: "MANAGER_EMAIL_UNVERIFIED",
        message: "Please verify your Store Manager email before signing in. Use the resend verification option if you cannot find the email.",
      });
    }
    if (user.role === "manager" && user.managerVerificationStatus === "rejected") {
      return res.status(403).json({ code: "MANAGER_REJECTED", message: "Your Store Manager application was not approved. Contact GreenBasket support." });
    }
    if (user.role === "manager" && user.managerVerificationStatus !== "approved") {
      return res.status(403).json({ code: "MANAGER_PENDING", message: "Your email is verified. Your Store Manager application is waiting for administrator approval." });
    }
    if (!user.isActive) return res.status(403).json({ message: "Your account is currently inactive. Contact an administrator." });

    return res.json({ token: createToken(user), user: safeUser(user) });
  } catch (error) {
    next(error);
  }
});

router.post("/google", async (req, res, next) => {
  try {
    const { credential, role = "customer", storeName = "" } = req.body || {};
    if (!process.env.GOOGLE_CLIENT_ID) return res.status(503).json({ message: "Google sign-in is not configured on the server." });
    if (typeof credential !== "string" || !credential) return res.status(400).json({ message: "Google credential is required." });

    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.email || payload.email_verified !== true) {
      return res.status(401).json({ message: "Google did not provide a verified email address." });
    }

    const normalizedEmail = payload.email.toLowerCase();
    let user = await User.findOne({ email: normalizedEmail }).populate("store");

    if (!user) {
      const safeRole = ["customer", "manager"].includes(role) ? role : "customer";
      user = await User.create({
        name: payload.name || "GreenBasket user",
        email: normalizedEmail,
        photoURL: payload.picture || "",
        role: safeRole,
        googleId: payload.sub,
        emailVerified: true,
        ...(safeRole === "manager" ? { isActive: false, managerVerificationStatus: "pending" } : {}),
      });

      if (safeRole === "manager") {
        const label = (typeof storeName === "string" ? storeName.trim() : "") || `${payload.name || "My"}'s Grocery`;
        const slug = `${slugify(label)}-${Date.now().toString().slice(-5)}`;
        const store = await Store.create({ name: label, slug, manager: user._id, isActive: false });
        user.store = store._id;
        await user.save();
      }
    } else if (user.emailVerified !== true) {
      // A verified Google ID token also proves ownership of this email address.
      user.emailVerified = true;
      user.emailVerificationTokenHash = null;
      user.emailVerificationExpires = null;
      await user.save();
    }

    await user.populate("store");

    if (user.role === "manager" && user.managerVerificationStatus === "rejected") {
      return res.status(403).json({ code: "MANAGER_REJECTED", message: "Your Store Manager application was not approved. Contact GreenBasket support." });
    }
    if (user.role === "manager" && user.managerVerificationStatus !== "approved") {
      return res.status(202).json({
        registrationPending: true,
        message: user.emailVerified
          ? "Your Google email is verified. Your Store Manager application is waiting for administrator approval."
          : "Your Store Manager email must be verified before admin approval.",
      });
    }
    if (!user.isActive) return res.status(403).json({ message: "Your account is currently inactive." });

    return res.json({ token: createToken(user), user: safeUser(user) });
  } catch (error) {
    next(error);
  }
});

router.get("/me", requireAuth, (req, res) => {
  res.json({ user: safeUser(req.user) });
});

router.patch("/profile", requireAuth, async (req, res, next) => {
  try {
    const { name, photoURL } = req.body || {};
    if (typeof name === "string" && name.trim()) req.user.name = name.trim();
    if (typeof photoURL === "string") {
      if (photoURL && !/^https:\/\//i.test(photoURL)) {
        return res.status(400).json({ message: "Profile photo must be an uploaded HTTPS image." });
      }
      req.user.photoURL = photoURL;
    }
    await req.user.save();
    await req.user.populate("store");
    return res.json({ user: safeUser(req.user) });
  } catch (error) {
    next(error);
  }
});

export default router;
