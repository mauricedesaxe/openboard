type DeadlineBounds = { min: string; max: string };

/** Widens the picker only for the stored deadline, which stays valid while unchanged. */
export function deadlineInputRange(input: {
  bounds: DeadlineBounds;
  localDateTime: string;
  storedDeadline: string | undefined;
}): DeadlineBounds {
  const { bounds, localDateTime, storedDeadline } = input;
  if (!storedDeadline || localDateTime !== storedDeadline) return bounds;
  return {
    min: storedDeadline < bounds.min ? storedDeadline : bounds.min,
    max: storedDeadline > bounds.max ? storedDeadline : bounds.max,
  };
}

export function deadlineInputError(input: {
  allowStored: boolean;
  deadline: string | undefined;
  localDateTime: string;
  max: string;
  min: string;
}): { message: string; path: (string | number)[] } | undefined {
  if (!input.localDateTime) {
    return {
      message: "Choose a deadline.",
      path: ["deadline"],
    };
  }
  if (!input.allowStored && input.localDateTime < input.min) {
    return {
      message: "Choose a deadline in the future.",
      path: ["deadline"],
    };
  }
  if (!input.allowStored && input.localDateTime > input.max) {
    return {
      message: "Choose a deadline on or before the event end date.",
      path: ["deadline"],
    };
  }
  if (!input.deadline) {
    return {
      message: "Choose a deadline that exists in the event timezone.",
      path: ["deadline"],
    };
  }
  return undefined;
}
