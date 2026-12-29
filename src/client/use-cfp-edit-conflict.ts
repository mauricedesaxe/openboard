import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { CfpDefinitionInput } from "../shared/cfps";

import {
  cfpPartLabels,
  reconcileCfpEdits,
  sameCfpPart,
  withUsableFileTypes,
  type CfpPart,
  type CfpReconciliation,
  type SavedCfp,
} from "./cfp-reconciliation";
import { useTRPC } from "./trpc";

export type CfpEditConflict = Omit<CfpReconciliation, "definition"> & {
  local: CfpDefinitionInput;
  saved: SavedCfp;
  justLocked: boolean;
  justPublished: boolean;
  choices: Partial<Record<CfpPart, "local" | "saved">>;
};

export function useCfpEditConflict({
  cfp,
  definition,
  replaceDefinition,
  slug,
}: {
  cfp: SavedCfp | null;
  definition: CfpDefinitionInput;
  replaceDefinition: (next: CfpDefinitionInput) => void;
  slug: string;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [base, setBase] = useState<CfpDefinitionInput & Partial<SavedCfp>>(
    () => (cfp ? withUsableFileTypes(cfp) : definition),
  );
  const [newerSaved, setNewerSaved] = useState<SavedCfp>();
  const [conflict, setConflict] = useState<CfpEditConflict>();
  const [replacedCount, setReplacedCount] = useState(0);

  // Reconciling while rendering uses the latest edits. A request callback would
  // use those from when the save began and drop anything typed since.
  if (newerSaved) {
    const reconciled = reconcileCfpEdits({
      base,
      local: definition,
      saved: newerSaved,
    });
    setNewerSaved(undefined);
    setBase(newerSaved);
    replace(reconciled.definition);
    setConflict(newConflict(reconciled, base, definition, newerSaved));
  }

  function replace(next: CfpDefinitionInput) {
    replaceDefinition(next);
    setReplacedCount((count) => count + 1);
  }

  function chooseVersion(part: CfpPart, version: "local" | "saved") {
    if (!conflict) return;
    setConflict({
      ...conflict,
      choices: { ...conflict.choices, [part]: version },
    });
    const showsSaved = sameCfpPart(part, definition, conflict.saved);
    if (showsSaved !== (version === "saved")) {
      replace({ ...definition, [part]: conflict[version][part] });
    }
  }

  /** Returns nothing when another organizer created this draft meanwhile. */
  function startSave(current: SavedCfp) {
    if (base.revision === undefined) {
      setNewerSaved(withUsableFileTypes(current));
      return undefined;
    }
    setConflict(undefined);
    return { expectedDeadline: base.deadline, expectedRevision: base.revision };
  }

  function markSaved(saved: SavedCfp) {
    setBase(withUsableFileTypes(saved));
    setConflict(undefined);
  }

  async function handleSaveError(error: {
    data?: { code: string } | null | undefined;
  }) {
    if (error.data?.code !== "CONFLICT") return;
    const setup = await queryClient
      .fetchQuery({
        ...trpc.cfps.getSetup.queryOptions({ slug }),
        staleTime: 0,
      })
      .catch(() => undefined);
    const saved = savedVersion(setup, cfp?.id);
    if (saved && differsFrom(base, saved)) setNewerSaved(saved);
  }

  return {
    chooseVersion,
    conflict,
    handleSaveError,
    markSaved,
    replacedCount,
    startSave,
    undecidedMessage: () => undecidedMessage(conflict),
  };
}

/** A form that was never saved competes with the draft created meanwhile. */
function savedVersion(
  setup: { draft: SavedCfp | null; open: SavedCfp | null } | undefined,
  editedId: SavedCfp["id"] | undefined,
) {
  const saved =
    editedId === undefined
      ? setup?.draft
      : [setup?.open, setup?.draft].find((version) => version?.id === editedId);
  return saved && withUsableFileTypes(saved);
}

function differsFrom(base: Partial<SavedCfp>, saved: SavedCfp): boolean {
  return (
    saved.revision !== base.revision ||
    saved.structureLocked !== base.structureLocked
  );
}

function newConflict(
  { adopted, locked, overlapping }: CfpReconciliation,
  base: Partial<SavedCfp>,
  local: CfpDefinitionInput,
  saved: SavedCfp,
): CfpEditConflict {
  return {
    adopted,
    locked,
    overlapping,
    local,
    saved,
    justLocked: saved.revision === base.revision,
    justPublished: base.status === "draft" && saved.status === "open",
    choices: {},
  };
}

function undecidedMessage(
  conflict: CfpEditConflict | undefined,
): string | undefined {
  const undecided = conflict?.overlapping.find(
    (part) => !conflict.choices[part],
  );
  return (
    undecided &&
    `${cfpPartLabels[undecided]}: choose which version to keep before saving.`
  );
}
