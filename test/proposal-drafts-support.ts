import type {
  DraftScope,
  KeptDraft,
  ProposalViewer,
} from "../src/client/proposal-draft-store";
import type { LocalProposalFile } from "../src/client/proposal-file-store";

export const ada = { id: "user-ada", email: "ada@example.com" };
export const bea = { id: "user-bea", email: "bea@example.com" };
const cfp = { cfpId: "3f0c4c1e-2f3e-4c57-9d55-0f0a3f3a9c11", slug: "harbour" };

// Workers have no Web Storage, so this keeps the same string-only contract over a map.
export class MemoryStorage implements Storage {
  constructor(private readonly entries = new Map<string, string>()) {}
  get length() {
    return this.entries.size;
  }
  clear() {
    this.entries.clear();
  }
  getItem(key: string) {
    return this.entries.get(key) ?? null;
  }
  key(index: number) {
    return [...this.entries.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.entries.delete(key);
  }
  setItem(key: string, value: string) {
    this.entries.set(key, value);
  }
  copy() {
    return new MemoryStorage(new Map(this.entries));
  }
  contents() {
    return [...this.entries.values()].join("\n");
  }
}

export function scopeFor(viewer: ProposalViewer): DraftScope {
  return { ...cfp, viewer };
}

export function withTitle(
  draft: KeptDraft,
  title: string,
  speakerEmail: string,
) {
  return {
    ...draft,
    coreAnswers: { ...draft.coreAnswers, title, speakerEmail },
  };
}

export function outlineFile(content: string): LocalProposalFile {
  return {
    uploadId: crypto.randomUUID(),
    fileName: "outline.pdf",
    contentType: "application/pdf",
    bytes: new TextEncoder().encode(`%PDF-1.4 ${content}`).buffer,
  };
}
