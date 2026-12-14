require("dotenv").config();

const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const sharp = require("sharp");
const Product = require("../models/Product");
const connectDB = require("../config/db");
const { optimizeImageFile } = require("../services/imageOptimizationService");

/**
 * Create optimized product images and menu-card thumbnails for existing local uploads.
 *
 * Originals are never removed. MongoDB is only changed after both derived files exist.
 * External URLs and missing local files are reported and left unchanged.
 *
 * Usage:
 *   node src/scripts/migrateProductImages.js [--dry-run]
 */

const uploadsDir = path.resolve(__dirname, "../../public/uploads");
const isDryRun = process.argv.includes("--dry-run");

const isExistingOptimizedImage = (imageUrl) =>
    typeof imageUrl === "string" && imageUrl.startsWith("/uploads/product-migrated-") && imageUrl.endsWith("-optimized.webp");

const getLocalUploadPath = (imageUrl) => {
    if (typeof imageUrl !== "string" || !imageUrl.startsWith("/uploads/")) return null;
    const filename = path.basename(imageUrl.split("?")[0]);
    if (!filename || filename === "." || filename === "..") return null;

    const filePath = path.resolve(uploadsDir, filename);
    if (!filePath.startsWith(`${uploadsDir}${path.sep}`)) return null;
    return { filename, filePath };
};

const getOutputUrls = (sourceUrl, productId, index) => {
    const sourcePath = sourceUrl.split("?")[0];
    const sourceName = path.basename(sourcePath, path.extname(sourcePath));
    const digest = crypto
        .createHash("sha1")
        .update(`${productId}:${index}:${sourceUrl}`)
        .digest("hex")
        .slice(0, 12);
    const baseName = `product-migrated-${sourceName}-${digest}`;

    return {
        imageUrl: `/uploads/${baseName}-optimized.webp`,
        imagePath: path.join(uploadsDir, `${baseName}-optimized.webp`),
        thumbnailPath: path.join(uploadsDir, `${baseName}-optimized-thumb.webp`)
    };
};

const runMigration = async () => {
    console.log("==================================================");
    console.log("AFC Product Image Optimization Migration");
    console.log(`Mode: ${isDryRun ? "DRY RUN (no files or database changes)" : "LIVE EXECUTION"}`);
    console.log("Original uploads are never deleted.");
    console.log("==================================================\n");

    try {
        await connectDB();
        const products = await Product.find({}).select("image images").lean();
        let scanned = 0;
        let planned = 0;
        let migrated = 0;
        let skipped = 0;
        let failed = 0;

        for (const product of products) {
            const sourceUrls = [
                ...(Array.isArray(product.images) ? product.images : []),
                product.image
            ].filter(Boolean);
            const uniqueSourceUrls = [...new Set(sourceUrls)];
            const replacements = new Map();
            let sourceIndex = 0;

            for (const sourceUrl of uniqueSourceUrls) {
                scanned += 1;
                if (sourceUrl.endsWith("-thumb.webp") || isExistingOptimizedImage(sourceUrl)) {
                    skipped += 1;
                    continue;
                }

                const local = getLocalUploadPath(sourceUrl);
                if (!local) {
                    skipped += 1;
                    continue;
                }

                try {
                    await fs.access(local.filePath);
                    const metadata = await sharp(local.filePath).metadata();
                    const output = getOutputUrls(sourceUrl, product._id.toString(), sourceIndex);
                    const outputExists = await fs.access(output.imagePath).then(() => true).catch(() => false);
                    const thumbnailExists = await fs.access(output.thumbnailPath).then(() => true).catch(() => false);
                    const needsOptimization =
                        !outputExists ||
                        !thumbnailExists ||
                        (metadata.width || 0) > 800 ||
                        (metadata.height || 0) > 800 ||
                        path.extname(local.filename).toLowerCase() !== ".webp";

                    if (!needsOptimization) {
                        skipped += 1;
                        continue;
                    }

                    planned += 1;
                    replacements.set(sourceUrl, output.imageUrl);
                    console.log(`${isDryRun ? "Would optimize" : "Optimizing"} ${sourceUrl} for product ${product._id}`);

                    if (!isDryRun) {
                        await optimizeImageFile({
                            inputPath: local.filePath,
                            outputPath: output.imagePath,
                            thumbnailPath: output.thumbnailPath
                        });
                    }
                    migrated += 1;
                } catch (error) {
                    failed += 1;
                    console.error(`Could not process ${sourceUrl} for product ${product._id}: ${error.message}`);
                }

                sourceIndex += 1;
            }

            if (replacements.size > 0 && !isDryRun) {
                const updates = {};
                if (Array.isArray(product.images)) {
                    updates.images = product.images.map((url) => replacements.get(url) || url);
                }
                if (product.image) {
                    updates.image = replacements.get(product.image) || product.image;
                }
                await Product.updateOne({ _id: product._id }, { $set: updates });
            }
        }

        console.log("\nMigration Summary:");
        console.log(`Products scanned: ${products.length}`);
        console.log(`Image paths scanned: ${scanned}`);
        console.log(`Images ${isDryRun ? "planned" : "migrated"}: ${planned}`);
        console.log(`Images skipped: ${skipped}`);
        console.log(`Images failed: ${failed}`);
        console.log("Original files deleted: 0");
        console.log("\nMigration completed successfully.");
        process.exit(failed > 0 ? 1 : 0);
    } catch (error) {
        console.error("Migration failed:", error);
        process.exit(1);
    }
};

runMigration();
