export function isPostgresqlUniqueViolation(error: unknown, constraint: string): boolean {
  const seen = new Set<object>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error);
    if ('code' in error && error.code === '23505' && 'constraint' in error && error.constraint === constraint)
      return true;
    error = 'cause' in error ? error.cause : undefined;
  }
  return false;
}
