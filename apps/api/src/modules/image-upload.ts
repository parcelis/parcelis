import { imageUploadMaxSizeMessage } from "@parcelis/schemas";

import { TRPCError } from "@trpc/server";

import {
  assertImageObjectSize,
  deletePropertyImageObject,
  ObjectExceedsMaximumSizeError,
} from "./object-storage.config";

export async function verifyImageUpload(objectKey: string) {
  try {
    await assertImageObjectSize(objectKey);
  } catch (error) {
    if (error instanceof ObjectExceedsMaximumSizeError) {
      await deletePropertyImageObject(objectKey).catch(() => undefined);
      throw new TRPCError({ code: "BAD_REQUEST", message: imageUploadMaxSizeMessage });
    }
    console.error("Failed to validate image upload.", { error, objectKey });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "The image upload could not be verified. Please upload it again.",
    });
  }
}
