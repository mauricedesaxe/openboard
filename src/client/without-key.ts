export function withoutKey<Value>(
  record: Record<string, Value>,
  key: string,
): Record<string, Value> {
  return Object.fromEntries(
    Object.entries(record).filter(([candidate]) => candidate !== key),
  );
}
