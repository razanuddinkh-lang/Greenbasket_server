// @ts-nocheck
import { Router } from "express";
import multer from "multer";
import { requireAuth, allowRoles } from "../middleware/auth.js";
import { uploadImageBuffer } from "../utils/cloudinary.js";

const router = Router();
const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
  fileFilter(_req, file, callback) {
    if (!allowedTypes.has(file.mimetype)) return callback(new Error("Choose a JPG, PNG, WEBP or AVIF image."));
    callback(null, true);
  }
});

function parseSingleImage(req, res, next) {
  upload.single("file")(req, res, error => {
    if (error) return res.status(400).json({ message: error.message || "Could not process the image file." });
    if (!req.file) return res.status(400).json({ message: "Choose an image file from your device first." });
    next();
  });
}

async function sendUploadedImage(req, res, folder) {
  try {
    const result = await uploadImageBuffer(req.file, folder);
    return res.status(201).json({
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height
    });
  } catch (error) {
    console.error("Cloudinary image upload failed:", error.message);
    return res.status(502).json({ message: error.message.includes("not configured") ? error.message : "Image upload failed. Check the Cloudinary server credentials and try again." });
  }
}

// A small public upload allowance is used only for the optional registration avatar.
// The URL is attached to a newly created account by the registration endpoint.
router.post("/registration-profile", parseSingleImage, (req, res) =>
  sendUploadedImage(req, res, "greenbasket/pending-profiles")
);

router.post("/product", requireAuth, allowRoles("manager", "admin"), parseSingleImage, (req, res) =>
  sendUploadedImage(req, res, "greenbasket/products")
);

router.post("/profile", requireAuth, parseSingleImage, (req, res) =>
  sendUploadedImage(req, res, "greenbasket/profiles")
);

export default router;
