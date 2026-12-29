import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, select: false },
    photoURL: { type: String, default: "" },
    role: { type: String, enum: ["admin", "manager", "customer"], default: "customer", index: true },
    isActive: { type: Boolean, default: true },

    // Google ID-token users have a verified email. Password-created customers are
    // allowed to use the store immediately; Store Managers must verify explicitly.
    emailVerified: { type: Boolean, default: true, index: true },
    emailVerificationTokenHash: { type: String, default: null, select: false },
    emailVerificationExpires: { type: Date, default: null, select: false },

    managerVerificationStatus: {
      type: String,
      enum: ["not_required", "pending", "approved", "rejected"],
      default: "not_required",
      index: true,
    },
    managerVerifiedAt: { type: Date, default: null },
    managerVerifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    managerReviewedAt: { type: Date, default: null },
    managerReviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    store: { type: mongoose.Schema.Types.ObjectId, ref: "Store", default: null },
    googleId: { type: String, default: "" },

    passwordResetTokenHash: { type: String, default: null, select: false },
    passwordResetExpires: { type: Date, default: null, select: false },
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export default mongoose.models.User || mongoose.model("User", userSchema);
