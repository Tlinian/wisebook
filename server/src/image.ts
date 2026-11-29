import sharp from 'sharp';
import { AppError } from './errors.ts';

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export async function receiptImage(bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new AppError(413, 'IMAGE_TOO_LARGE', '请选择不超过 6 MB 的图片');
  try {
    const image = sharp(bytes, { limitInputPixels: 20_000_000, failOn: 'warning' });
    const metadata = await image.metadata();
    if (!['jpeg', 'png', 'webp'].includes(metadata.format || '') || (metadata.pages || 1) > 1) {
      throw new Error('unsupported');
    }
    // Decode to verify the content, apply EXIF orientation, strip metadata, and bound model input size.
    return await image.rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 90 }).toBuffer();
  } catch {
    throw new AppError(400, 'INVALID_IMAGE', '请选择清晰的 JPG、PNG 或 WebP 静态图片，图片损坏或尺寸过大时请重新截图');
  }
}
