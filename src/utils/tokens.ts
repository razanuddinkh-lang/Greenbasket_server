import jwt from "jsonwebtoken";

export function createToken(user: any): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters.");
  }

  return jwt.sign(
    { sub: user._id.toString(), role: user.role, pv: user.tokenVersion || 0 },
    secret,
    { expiresIn: process.env.JWT_EXPIRES_IN || "7d" } as jwt.SignOptions,
  );
}

export function safeUser(user: any): Record<string, unknown> {
  const value = user?.toObject ? user.toObject() : { ...user };
  const {
    passwordHash,
    passwordResetTokenHash,
    passwordResetExpires,
    tokenVersion,
    emailVerificationTokenHash,
    emailVerificationExpires,
    __v,
    ...safe
  } = value;
  return safe;
}
