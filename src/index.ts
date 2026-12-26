import "dotenv/config";
import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import cors, { type CorsOptions } from "cors";
import { createRequire } from "node:module";

import morgan from "morgan";
import mongoose from "mongoose";
import { rateLimit } from "express-rate-limit";

import { connectDB } from "./config/db.js";
import authRoutes from "./routes/auth.routes.js";
import productRoutes from "./routes/products.routes.js";
import storeRoutes from "./routes/stores.routes.js";
import orderRoutes from "./routes/orders.routes.js";
import dashboardRoutes from "./routes/dashboard.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import aiRoutes from "./routes/ai.routes.js";
import paymentRoutes from "./routes/payments.routes.js";
import uploadRoutes from "./routes/uploads.routes.js";

/**
 * Helmet publishes separate ESM and CommonJS entry points. With this project's
 * NodeNext + ESM configuration, TypeScript can resolve the Helmet declaration
 * as a module namespace instead of the callable CommonJS factory. createRequire
 * deliberately loads Helmet's CommonJS entry point at runtime.
 */
const nodeRequire = createRequire(import.meta.url);

type GreenBasketHelmetOptions = {
  crossOriginResourcePolicy?: {
    policy?: "same-origin" | "same-site" | "cross-origin";
  } | false;
};

const helmet = nodeRequire("helmet") as (
  options?: GreenBasketHelmetOptions,
) => RequestHandler;

const app = express();
const port = Number(process.env.PORT || 5000);
const isProduction = process.env.NODE_ENV === "production";

app.disable("x-powered-by");
app.set("trust proxy", 1);

/** Normalize URLs to their browser origin, removing paths and trailing slashes. */
function normalizeOrigin(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

const configuredOrigins = [
  process.env.FRONTEND_URL,
  ...(process.env.CORS_ORIGINS || "").split(/[\s,]+/),
]
  .map((value) => normalizeOrigin(value))
  .filter((value): value is string => Boolean(value));

const allowedOrigins = new Set(configuredOrigins);

/** Local browser origins are permitted in development, never in production. */
function isAllowedLocalOrigin(origin: string): boolean {
  if (isProduction) return false;

  try {
    const url = new URL(origin);
    const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return url.protocol === "http:" && localHosts.has(url.hostname);
  } catch {
    return false;
  }
}

/** Optional ngrok frontends are accepted only in development and only on ngrok domains. */
function isAllowedNgrokOrigin(origin: string): boolean {
  if (isProduction || process.env.CORS_ALLOW_NGROK === "false") return false;

  try {
    const url = new URL(origin);
    const hostname = url.hostname.toLowerCase();
    const trustedNgrokSuffixes = [
      ".ngrok-free.app",
      ".ngrok-free.dev",
      ".ngrok.io",
    ];

    return (
      url.protocol === "https:" &&
      trustedNgrokSuffixes.some((suffix) => hostname.endsWith(suffix))
    );
  } catch {
    return false;
  }
}

const corsOptions: CorsOptions = {
  origin(origin, callback) {
    // Server-to-server requests, curl, Postman and gateway IPN have no browser Origin.
    if (!origin) return callback(null, true);

    const normalizedOrigin = normalizeOrigin(origin);
    const allowed = Boolean(
      normalizedOrigin &&
        (allowedOrigins.has(normalizedOrigin) ||
          isAllowedLocalOrigin(origin) ||
          isAllowedNgrokOrigin(origin)),
    );

    if (allowed) return callback(null, true);

    // The browser cannot read a rejected CORS response; this log identifies the exact origin.
    console.error("[GreenBasket CORS] Origin rejected:", {
      origin,
      normalizedOrigin,
      configuredOrigins: [...allowedOrigins],
      environment: process.env.NODE_ENV || "development",
    });

    return callback(new Error("This origin is not allowed by GreenBasket CORS policy."));
  },
  methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
  exposedHeaders: ["Content-Length"],
  credentials: false, // GreenBasket uses Bearer JWTs, not cross-site cookies.
  maxAge: 86400,
  optionsSuccessStatus: 204,
};

/**
 * SSLCommerz return and IPN endpoints are not browser JavaScript APIs.
 * Their callbacks are server-to-server or top-level form navigations, so they must
 * not be rejected because the Origin belongs to SSLCommerz rather than our frontend.
 * All normal API endpoints continue to use the strict CORS allow-list above.
 */
const sslCallbackPaths = new Set([
  "/api/payments/success",
  "/api/payments/fail",
  "/api/payments/cancel",
  "/api/payments/ipn",
]);

const corsMiddleware: RequestHandler = (req, res, next) => {
  const isGatewayCallback = sslCallbackPaths.has(req.path.replace(/\/+$/, ""));
  if (isGatewayCallback && req.method !== "OPTIONS") return next();
  return cors(corsOptions)(req, res, next);
};

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);
app.use(corsMiddleware);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

if (process.env.NODE_ENV !== "test") {
  app.use(morgan("combined"));
}

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 25,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { message: "Too many authentication attempts. Please try again later." },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { message: "The assistant is receiving too many requests. Try again shortly." },
});

const publicUploadLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { message: "Too many image uploads. Please try again later." },
});

app.get("/", (_req, res) => {
  res.json({ name: "GreenBasket API", status: "ok", version: "2.0.0" });
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    database: "greenbasket",
    environment: process.env.NODE_ENV || "development",
  });
});

// Safe diagnostic endpoint for resolving local CORS configuration. It never exposes secrets.
if (!isProduction) {
  app.get("/health/cors", (req, res) => {
    const origin = req.headers.origin;
    const normalizedOrigin = typeof origin === "string" ? normalizeOrigin(origin) : null;
    res.json({
      requestOrigin: origin || null,
      normalizedOrigin,
      explicitlyConfigured: normalizedOrigin ? allowedOrigins.has(normalizedOrigin) : false,
      localDevelopmentOrigin: typeof origin === "string" ? isAllowedLocalOrigin(origin) : false,
      ngrokDevelopmentOrigin: typeof origin === "string" ? isAllowedNgrokOrigin(origin) : false,
      corsAllowNgrok: process.env.CORS_ALLOW_NGROK !== "false",
      environment: process.env.NODE_ENV || "development",
    });
  });
}

app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/stores", storeRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/ai", aiLimiter, aiRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/uploads/registration-profile", publicUploadLimiter);
app.use("/api/uploads", uploadRoutes);

app.use((_req, res) => {
  res.status(404).json({ message: "API route not found." });
});

const errorHandler: ErrorRequestHandler = (error: Error & { status?: number; statusCode?: number; code?: number; errors?: Record<string, { message: string }> }, _req, res, _next) => {
  console.error("[GreenBasket API error]", error);

  if (error.name === "ValidationError" && error.errors) {
    res.status(400).json({
      message: Object.values(error.errors).map((item) => item.message).join(" "),
    });
    return;
  }

  if (error.code === 11000) {
    res.status(409).json({ message: "This record already exists." });
    return;
  }

  if (error.message.includes("CORS policy")) {
    res.status(403).json({
      message: error.message,
      code: "CORS_ORIGIN_DENIED",
    });
    return;
  }

  const candidateStatus = Number(error.status || error.statusCode || 500);
  const status = candidateStatus >= 400 && candidateStatus < 600 ? candidateStatus : 500;
  res.status(status).json({
    message: isProduction ? "An unexpected server error occurred." : error.message || "Server error",
  });
};

app.use(errorHandler);

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error("JWT_SECRET must be set to a random secret of at least 32 characters.");
}

async function migrateLegacyManagerApprovals(): Promise<void> {
  // Use MongoDB native collections for this one-time migration. This avoids
  // coupling a startup migration to Mongoose's inferred query generics while
  // preserving the same users/stores collections used by the User and Store models.
  const usersCollection = mongoose.connection.collection("users");
  const storesCollection = mongoose.connection.collection("stores");

  const unreviewedManagers = await usersCollection
    .find(
      {
        role: "manager",
        managerVerificationStatus: { $in: ["not_required", null] },
      },
      { projection: { _id: 1 } },
    )
    .toArray();

  if (unreviewedManagers.length === 0) return;

  const managerIds = unreviewedManagers.map((manager) => manager._id);

  await usersCollection.updateMany(
    { _id: { $in: managerIds } },
    {
      $set: {
        managerVerificationStatus: "pending",
        isActive: false,
      },
    },
  );

  await storesCollection.updateMany(
    { manager: { $in: managerIds } },
    { $set: { isActive: false } },
  );

  console.log(
    `[GreenBasket] ${unreviewedManagers.length} legacy manager(s) moved to pending admin review.`,
  );
}

async function startServer(): Promise<void> {
  await connectDB();
  await migrateLegacyManagerApprovals();

  app.listen(port, "0.0.0.0", () => {
    console.log(`[GreenBasket] Express + TypeScript API listening on port ${port}`);
    console.log(`[GreenBasket] MongoDB database: greenbasket`);
    console.log(`[GreenBasket] Explicit CORS origins: ${[...allowedOrigins].join(", ") || "none"}`);
    console.log(
      `[GreenBasket] Development localhost CORS: ${isProduction ? "disabled" : "enabled"}`,
    );
    console.log(
      `[GreenBasket] SSLCommerz callback CORS bypass: ${[...sslCallbackPaths].join(", ")}`,
    );
  });
}

void startServer().catch((error: Error) => {
  console.error("[GreenBasket] Could not start API:", error.message);
  process.exit(1);
});
