// ============================================================
// PHOTO UPLOADS
// Small photos go up untouched. Photos over the 10 MB limit are
// resized on the device first (the same behavior as v1).
// ============================================================

import { db } from "../supabase.js";
import { PHOTO_BUCKET } from "../config.js";
import { readPhotoInfo } from "./exif.js";
import { fieldsFromInfo, saveMeta } from "./metadata.js";

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;

export const PHOTO_EXTENSIONS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic"
};

export const PHOTO_ACCEPT = Object.keys(PHOTO_EXTENSIONS).join(",");

export async function preparePhoto(file) {
  if (!Object.prototype.hasOwnProperty.call(PHOTO_EXTENSIONS, file.type)) {
    throw new Error("Please choose a JPG, PNG, WEBP, or HEIC photo.");
  }

  if (file.size <= MAX_PHOTO_BYTES) {
    return file;
  }

  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");

  try {
    const picture = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(
        "Couldn't resize this photo. Try saving it as a JPEG first."
      ));
      img.src = url;
    });

    let scale = Math.min(
      1, 2560 / Math.max(picture.naturalWidth, picture.naturalHeight)
    );

    // Retry at smaller sizes if the JPEG is still over the limit.
    for (let attempt = 0; attempt < 5; attempt++) {
      canvas.width = Math.max(1, Math.round(picture.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(picture.naturalHeight * scale));

      const context = canvas.getContext("2d");
      if (!context) throw new Error("Couldn't resize this photo.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);

      const blob = await new Promise(resolve =>
        canvas.toBlob(resolve, "image/jpeg", 0.88)
      );

      if (blob && blob.size > 0 && blob.size <= MAX_PHOTO_BYTES) {
        return blob;
      }

      scale *= 0.7;
    }

    throw new Error("Couldn't make this photo small enough. Try a smaller copy.");
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = 0;
    canvas.height = 0;
  }
}

// Upload one photo and create its database row.
// If the row can't be saved, the uploaded file is removed again.
// The date and place are read from the ORIGINAL file first, because
// resizing strips them. Problems reading them never stop the upload.
export async function uploadPhoto(file, userId) {
  const info = Object.prototype.hasOwnProperty.call(PHOTO_EXTENSIONS, file.type)
    ? await readPhotoInfo(file)
    : null;

  const uploadFile = await preparePhoto(file);
  const extension = PHOTO_EXTENSIONS[uploadFile.type];
  const storagePath = `${userId}/${crypto.randomUUID()}.${extension}`;

  const { error: uploadError } = await db.storage
    .from(PHOTO_BUCKET)
    .upload(storagePath, uploadFile, {
      contentType: uploadFile.type,
      upsert: false
    });

  if (uploadError) throw uploadError;

  const { data, error: databaseError } = await db
    .from("photos")
    .insert({ storage_path: storagePath })
    .select("id, storage_path, created_at")
    .single();

  if (databaseError) {
    await db.storage.from(PHOTO_BUCKET).remove([storagePath]);
    throw databaseError;
  }

  if (info) {
    try {
      data.photo_metadata = await saveMeta(data.id, null, await fieldsFromInfo(info));
    } catch (error) {
      // The photo is saved; the backfill can read its date later.
      console.warn("Couldn't save photo date/place:", error);
    }
  }

  return data;
}

// Upload several photos one after another.
// onProgress({ index, total, phase }) reports where it is up to.
export async function uploadPhotos(files, userId, { onProgress } = {}) {
  const result = { saved: [], failed: 0, firstFailure: "" };

  for (const [index, file] of files.entries()) {
    onProgress?.({
      index,
      total: files.length,
      phase: file.size > MAX_PHOTO_BYTES ? "resizing" : "uploading"
    });

    try {
      result.saved.push(await uploadPhoto(file, userId));
    } catch (error) {
      console.error(`Failed to upload ${file.name}:`, error);
      result.failed++;
      if (!result.firstFailure) {
        result.firstFailure = error.message || "Upload failed.";
      }
    }
  }

  return result;
}
