// @ts-nocheck
import jwt from "jsonwebtoken";
import User from "../models/User.js";

export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: "Please sign in to continue." });

    const secret = process.env.JWT_SECRET;
    if (!secret) return res.status(500).json({ message: "Authentication is not configured on the server." });

    const payload = jwt.verify(token, secret);
    const user = await User.findById(payload.sub).populate("store");
    if (!user) return res.status(401).json({ message: "Your account is unavailable. Please contact support." });

    // Tokens issued before a password reset must not stay valid on other devices.
    if ((payload.pv || 0) !== (user.tokenVersion || 0)) {
      return res.status(401).json({ message: "Your password was changed. Please sign in again." });
    }

    if (user.role === "manager" && user.emailVerified !== true) {
      return res.status(403).json({
        message: "Please verify your manager email before using the dashboard.",
        code: "MANAGER_EMAIL_UNVERIFIED",
      });
    }
    if (user.role === "manager" && user.managerVerificationStatus !== "approved") {
      const rejected = user.managerVerificationStatus === "rejected";
      return res.status(403).json({
        message: rejected
          ? "Your Store Manager application was not approved. Contact GreenBasket support."
          : "Your Store Manager account is awaiting administrator approval.",
        code: rejected ? "MANAGER_REJECTED" : "MANAGER_PENDING",
      });
    }
    if (!user.isActive) return res.status(403).json({ message: "Your account is inactive. Contact an administrator." });

    req.user = user;
    return next();
  } catch {
    return res.status(401).json({ message: "Your session is invalid or expired. Please sign in again." });
  }
}

export function allowRoles(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: "You do not have permission to perform this action." });
    }
    return next();
  };
}
