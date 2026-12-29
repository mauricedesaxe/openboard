import type { StoredFile } from "../shared/files";

export function SubmissionFileLinks({
  files,
}: {
  files: Array<
    Pick<StoredFile, "fileName" | "url"> & { id: string; fieldKey: string }
  >;
}) {
  if (files.length === 0) return null;
  return (
    <div className="submission-files">
      <div className="eyebrow">Files</div>
      {files.map((file) => (
        <a href={file.url} key={file.id}>
          {file.fileName}
        </a>
      ))}
    </div>
  );
}
