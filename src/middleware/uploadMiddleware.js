const multer = require("multer");
const path = require("path");

// Keep uploads in memory until Sharp has produced the optimized image and thumbnail.
// This prevents the original JPEG/PNG from being written as the product asset.
const storage = multer.memoryStorage();

// File filter: strict validation for raster formats (JPEG, PNG, WebP)
const fileFilter = (req, file, cb) => {
    const allowedMimeTypes = ["image/jpeg", "image/png", "image/webp"];
    const allowedExtensions = [".jpg", ".jpeg", ".png", ".webp"];

    const ext = path.extname(file.originalname).toLowerCase();

    if (allowedMimeTypes.includes(file.mimetype) && allowedExtensions.includes(ext)) {
        cb(null, true);
    } else {
        cb(new Error("Invalid file type. Only JPEG, PNG, and WebP raster images are allowed."), false);
    }
};

const upload = multer({
    storage,
    limits: {
        fileSize: 5 * 1024 * 1024 // 5 MB limit
    },
    fileFilter
});

module.exports = upload;
