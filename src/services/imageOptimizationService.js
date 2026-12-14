const fs = require("fs/promises");
const path = require("path");
const sharp = require("sharp");

const OPTIMIZED_MAX_SIZE = 800;
const THUMBNAIL_SIZE = 400;
const WEBP_QUALITY = 80;

const optimizedImagePipeline = (input) =>
    sharp(input)
        .rotate()
        .resize({
            width: OPTIMIZED_MAX_SIZE,
            height: OPTIMIZED_MAX_SIZE,
            fit: "inside",
            withoutEnlargement: true
        })
        .webp({ quality: WEBP_QUALITY });

const thumbnailPipeline = (input) =>
    sharp(input)
        .rotate()
        .resize({
            width: THUMBNAIL_SIZE,
            height: THUMBNAIL_SIZE,
            fit: "cover",
            position: "centre"
        })
        .webp({ quality: WEBP_QUALITY });

const optimizeImageBuffer = async (buffer) => {
    const [image, thumbnail] = await Promise.all([
        optimizedImagePipeline(buffer).toBuffer({ resolveWithObject: true }),
        thumbnailPipeline(buffer).toBuffer({ resolveWithObject: true })
    ]);

    return {
        imageBuffer: image.data,
        thumbnailBuffer: thumbnail.data,
        imageInfo: image.info,
        thumbnailInfo: thumbnail.info
    };
};

const generateThumbnailFile = async ({ inputPath, thumbnailPath }) => {
    await fs.mkdir(path.dirname(thumbnailPath), { recursive: true });
    const thumbnailBuffer = await thumbnailPipeline(inputPath).toBuffer();
    await fs.writeFile(thumbnailPath, thumbnailBuffer);
    return { thumbnailPath, thumbnailBytes: thumbnailBuffer.length };
};

const optimizeImageFile = async ({ inputPath, outputPath, thumbnailPath }) => {
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const [imageBuffer, thumbnailResult] = await Promise.all([
        optimizedImagePipeline(inputPath).toBuffer(),
        generateThumbnailFile({ inputPath, thumbnailPath })
    ]);

    await fs.writeFile(outputPath, imageBuffer);

    return {
        outputPath,
        thumbnailPath,
        imageBytes: imageBuffer.length,
        thumbnailBytes: thumbnailResult.thumbnailBytes
    };
};

module.exports = {
    OPTIMIZED_MAX_SIZE,
    THUMBNAIL_SIZE,
    WEBP_QUALITY,
    optimizeImageBuffer,
    optimizeImageFile
};
