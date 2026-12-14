const express = require("express");
const { protect, authorize } = require("../middleware/authMiddleware");
const upload = require("../middleware/uploadMiddleware");
const AuditLog = require("../models/AuditLog");
const { optimizeImageBuffer } = require("../services/imageOptimizationService");
const path = require("path");
const fs = require("fs/promises");
const crypto = require("crypto");

const router = express.Router();

// Admin image upload endpoint
router.post(
    "/upload-image",
    protect,
    authorize("admin"),
    upload.single("image"),
    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: "No image file provided or invalid file format"
                });
            }

            const uploadDir = path.join(__dirname, "../../public/uploads");
            const uniqueSuffix = crypto.randomBytes(16).toString("hex");
            const optimizedFilename = `product-${uniqueSuffix}.webp`;
            const thumbnailFilename = `product-${uniqueSuffix}-thumb.webp`;
            const optimizedPath = path.join(uploadDir, optimizedFilename);
            const thumbnailPath = path.join(uploadDir, thumbnailFilename);

            const { imageBuffer, thumbnailBuffer, imageInfo, thumbnailInfo } =
                await optimizeImageBuffer(req.file.buffer);

            await fs.mkdir(uploadDir, { recursive: true });
            await Promise.all([
                fs.writeFile(optimizedPath, imageBuffer),
                fs.writeFile(thumbnailPath, thumbnailBuffer)
            ]);

            const imageUrl = `/uploads/${optimizedFilename}`;
            const thumbnailUrl = `/uploads/${thumbnailFilename}`;

            // Log upload audit
            await AuditLog.create({
                actor: req.user._id,
                actorEmail: req.user.email,
                action: "PRODUCT_IMAGE_UPLOAD",
                targetModel: "Product",
                targetRecord: optimizedFilename,
                details: {
                    filename: optimizedFilename,
                    thumbnailFilename,
                    originalSize: req.file.size,
                    optimizedSize: imageBuffer.length,
                    thumbnailSize: thumbnailBuffer.length,
                    dimensions: `${imageInfo.width}x${imageInfo.height}`,
                    thumbnailDimensions: `${thumbnailInfo.width}x${thumbnailInfo.height}`
                },
                ipAddress: req.ip
            }).catch(() => {});

            return res.status(200).json({
                success: true,
                message: "Image uploaded and optimized successfully",
                imageUrl,
                thumbnailUrl
            });
        } catch (error) {
            console.error("Image upload error:", error);
            return res.status(500).json({
                success: false,
                message: error.message || "Failed to upload image"
            });
        }
    }
);

// Cleanup image endpoint (deletes unreferenced or replaced local upload)
router.delete(
    "/delete-image",
    protect,
    authorize("admin"),
    async (req, res) => {
        try {
            const { imageUrl } = req.body;
            if (!imageUrl || !imageUrl.startsWith("/uploads/")) {
                return res.status(400).json({
                    success: false,
                    message: "Invalid image URL"
                });
            }

            const filename = path.basename(imageUrl);
            const uploadDir = path.join(__dirname, "../../public/uploads");
            const filePath = path.join(uploadDir, filename);
            const thumbnailPath = path.join(
                uploadDir,
                `${path.basename(filename, path.extname(filename))}-thumb.webp`
            );

            await fs.rm(filePath, { force: true });
            await fs.rm(thumbnailPath, { force: true });

            return res.status(200).json({
                success: true,
                message: "Image deleted successfully"
            });
        } catch (error) {
            console.error("Image delete error:", error);
            return res.status(500).json({
                success: false,
                message: "Failed to delete image"
            });
        }
    }
);

module.exports = router;
