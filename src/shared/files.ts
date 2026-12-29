import { z } from "zod";

export const MAX_STORED_FILE_BYTES = 10_000_000;
export const MAX_STORED_FILE_MB = MAX_STORED_FILE_BYTES / 1_000_000;
const MAX_STORED_FILE_BASE64_LENGTH = Math.ceil(MAX_STORED_FILE_BYTES / 3) * 4;

export const storedFileUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  contentType: z.string().trim().min(1).max(255),
  contentBase64: z.string().min(1).max(MAX_STORED_FILE_BASE64_LENGTH),
});

export type StoredFileId = string & { readonly __brand: "StoredFileId" };
export const storedFileIdSchema = z
  .uuid()
  .transform((value) => value as StoredFileId);
export type StoredFileUpload = z.infer<typeof storedFileUploadSchema>;

export const storedFileSchema = z.object({
  id: storedFileIdSchema,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  url: z.string(),
});

export type StoredFile = z.infer<typeof storedFileSchema>;

const startsWithBytes = (bytes: Uint8Array, ...signature: number[]) =>
  signature.every((value, index) => bytes[index] === value);

const asciiAt = (bytes: Uint8Array, start: number, end: number) =>
  new TextDecoder().decode(bytes.slice(start, end));

const FILE_TYPES = {
  "application/pdf": {
    label: "PDF",
    matches: (bytes: Uint8Array) => asciiAt(bytes, 0, 5) === "%PDF-",
  },
  "image/jpeg": {
    label: "JPEG",
    matches: (bytes: Uint8Array) => startsWithBytes(bytes, 0xff, 0xd8, 0xff),
  },
  "image/png": {
    label: "PNG",
    matches: (bytes: Uint8Array) =>
      startsWithBytes(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
  },
  "image/gif": {
    label: "GIF",
    matches: (bytes: Uint8Array) =>
      ["GIF87a", "GIF89a"].includes(asciiAt(bytes, 0, 6)),
  },
  "image/webp": {
    label: "WebP",
    matches: (bytes: Uint8Array) =>
      asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 12) === "WEBP",
  },
} as const;

export type SupportedFileType = keyof typeof FILE_TYPES;

// Object.keys widens to string; FILE_TYPES is a closed literal.
export const SUPPORTED_FILE_TYPES = Object.keys(
  FILE_TYPES,
) as SupportedFileType[];

export const supportedFileTypeSchema = z.enum(SUPPORTED_FILE_TYPES);

export function fileTypeLabels(types: SupportedFileType[]): string {
  return new Intl.ListFormat("en", { type: "disjunction" }).format(
    types.map((type) => FILE_TYPES[type].label),
  );
}

export function matchesStoredFileContentType(
  bytes: Uint8Array,
  contentType: string,
): boolean {
  const type = supportedFileTypeSchema.safeParse(contentType);
  return type.success && FILE_TYPES[type.data].matches(bytes);
}

/**
 * Calls saved before the builder offered a fixed list can name any MIME type or
 * a wildcard. Only the types returned here were ever storable.
 */
export function usableFileTypes(acceptedTypes: string[]): SupportedFileType[] {
  return SUPPORTED_FILE_TYPES.filter((type) =>
    acceptedTypes.some(
      (accepted) =>
        accepted === type ||
        (accepted.endsWith("/*") && type.startsWith(accepted.slice(0, -1))),
    ),
  );
}

export type FileRule = { acceptedTypes: string[]; maxSizeMb: number };

/** What a file's type and size alone rule out, before its bytes are read. */
export function declaredFileProblem(
  rule: FileRule,
  file: { contentType: string; sizeBytes: number },
): "type" | "size" | undefined {
  if (!usableFileTypes(rule.acceptedTypes).some((t) => t === file.contentType))
    return "type";
  return file.sizeBytes > rule.maxSizeMb * 1_000_000 ? "size" : undefined;
}

export function fileProblem(
  rule: FileRule,
  file: { bytes: Uint8Array; contentType: string },
): "type" | "size" | "content" | undefined {
  const declared = declaredFileProblem(rule, {
    contentType: file.contentType,
    sizeBytes: file.bytes.byteLength,
  });
  if (declared) return declared;
  return matchesStoredFileContentType(file.bytes, file.contentType)
    ? undefined
    : "content";
}
