import { colorFamily } from '../../shared/color.ts';

/**
 * All image work happens in the browser.
 *
 * This is what lets the server stay dependency-free (no `sharp`, no native
 * build) while still giving real colour detection with no API key: we downscale
 * for upload, make a thumbnail, and run k-means over the actual pixels.
 */

const MAX_EDGE = 1600;
const THUMB_EDGE = 480;
const JPEG_QUALITY = 0.86;

export interface ProcessedImage {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
  previewUrl: string;
  colors: Array<{ hex: string; name: string }>;
}

function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    // `imageOrientation` respects EXIF so phone photos aren't sideways.
    return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => loadViaImg(file));
  }
  return loadViaImg(file);
}

function loadViaImg(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file could not be read as an image.'));
    };
    image.src = url;
  });
}

function drawToCanvas(
  source: ImageBitmap | HTMLImageElement,
  maxEdge: number,
): { canvas: HTMLCanvasElement; width: number; height: number } {
  const sourceWidth = 'width' in source ? source.width : 0;
  const sourceHeight = 'height' in source ? source.height : 0;

  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Your browser blocked canvas rendering.');

  context.imageSmoothingQuality = 'high';
  context.drawImage(source as CanvasImageSource, 0, 0, width, height);

  return { canvas, width, height };
}

function toBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the image.'))),
      'image/jpeg',
      quality,
    );
  });
}

interface Pixel { r: number; g: number; b: number }

/**
 * k-means over sampled pixels.
 *
 * Two wardrobe-specific tweaks matter here: we drop near-white and near-black
 * pixels first (those are almost always the backdrop or shadow, not the
 * garment), and we weight towards the centre of the frame where the item is.
 */
function dominantColors(canvas: HTMLCanvasElement, k = 3): Array<{ hex: string; name: string }> {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];

  const { width, height } = canvas;
  const data = context.getImageData(0, 0, width, height).data;

  const samples: Pixel[] = [];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 6000)));

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const index = (y * width + x) * 4;
      const alpha = data[index + 3];
      if (alpha < 200) continue;

      const r = data[index];
      const g = data[index + 1];
      const b = data[index + 2];

      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const isBackdrop = (max > 244 && min > 236) || max < 18;
      if (isBackdrop) continue;

      // Centre-weighted: count central pixels twice.
      const centred =
        Math.abs(x / width - 0.5) < 0.28 && Math.abs(y / height - 0.5) < 0.32;

      samples.push({ r, g, b });
      if (centred) samples.push({ r, g, b });
    }
  }

  if (samples.length === 0) return [];

  // Deterministic seeding, so the same photo always yields the same swatches.
  let centroids: Pixel[] = [];
  for (let i = 0; i < k; i++) {
    centroids.push(samples[Math.floor((samples.length / (k + 1)) * (i + 1))]);
  }

  let assignments = new Array<number>(samples.length).fill(0);

  for (let iteration = 0; iteration < 12; iteration++) {
    let moved = false;

    for (let i = 0; i < samples.length; i++) {
      const pixel = samples[i];
      let best = 0;
      let bestDistance = Infinity;

      for (let c = 0; c < centroids.length; c++) {
        const centroid = centroids[c];
        const distance =
          (pixel.r - centroid.r) ** 2 + (pixel.g - centroid.g) ** 2 + (pixel.b - centroid.b) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = c;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        moved = true;
      }
    }

    const sums = centroids.map(() => ({ r: 0, g: 0, b: 0, count: 0 }));
    for (let i = 0; i < samples.length; i++) {
      const bucket = sums[assignments[i]];
      bucket.r += samples[i].r;
      bucket.g += samples[i].g;
      bucket.b += samples[i].b;
      bucket.count += 1;
    }

    centroids = sums.map((bucket, index) =>
      bucket.count === 0
        ? centroids[index]
        : { r: bucket.r / bucket.count, g: bucket.g / bucket.count, b: bucket.b / bucket.count },
    );

    if (!moved) break;
  }

  const counts = centroids.map(() => 0);
  for (const assignment of assignments) counts[assignment] += 1;

  const ranked = centroids
    .map((centroid, index) => ({ centroid, share: counts[index] / samples.length }))
    .filter((entry) => entry.share > 0.08)
    .sort((a, b) => b.share - a.share)
    .map((entry) => {
      const hex = `#${[entry.centroid.r, entry.centroid.g, entry.centroid.b]
        .map((channel) => Math.round(channel).toString(16).padStart(2, '0'))
        .join('')}`;
      return { hex, name: colorFamily(hex) };
    });

  // Folds and shadows split one garment colour across several centroids.
  // Keeping only the strongest swatch per colour family avoids offering the
  // user "burgundy, burgundy, burgundy" as three separate colours.
  const seen = new Set<string>();
  return ranked.filter((entry) => {
    if (seen.has(entry.name)) return false;
    seen.add(entry.name);
    return true;
  });
}

export async function processImage(file: File): Promise<ProcessedImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error(`"${file.name}" is not an image.`);
  }

  const bitmap = await loadBitmap(file);
  const { canvas, width, height } = drawToCanvas(bitmap, MAX_EDGE);
  const { canvas: thumbCanvas } = drawToCanvas(bitmap, THUMB_EDGE);

  const [full, thumb] = await Promise.all([
    toBlob(canvas, JPEG_QUALITY),
    toBlob(thumbCanvas, 0.78),
  ]);

  const colors = dominantColors(thumbCanvas, 3);

  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close();

  return {
    full,
    thumb,
    width,
    height,
    previewUrl: URL.createObjectURL(thumb),
    colors,
  };
}

export { colorFamily };
