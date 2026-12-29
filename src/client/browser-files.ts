import type { LocalProposalFile } from "./proposal-file-store";

const FILE_ENCODING_CHUNK_BYTES = 32_768;

export async function browserFileToBase64(file: File): Promise<string> {
  return bytesToBase64(await file.arrayBuffer());
}

export function fileUpload(file: LocalProposalFile) {
  return {
    uploadId: file.uploadId,
    fileName: file.fileName,
    contentType: file.contentType,
    contentBase64: bytesToBase64(file.bytes),
  };
}

function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (
    let offset = 0;
    offset < bytes.length;
    offset += FILE_ENCODING_CHUNK_BYTES
  ) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + FILE_ENCODING_CHUNK_BYTES),
    );
  }
  return btoa(binary);
}
