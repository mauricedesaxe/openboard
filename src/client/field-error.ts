export function fieldErrorId(name: string): string {
  return `${name}-error`;
}

export function fieldErrorProps(name: string, error: string | undefined) {
  return error
    ? { "aria-describedby": fieldErrorId(name), "aria-invalid": true as const }
    : {};
}
