/** Safe additive list fields; never infer an original actor from the latest lifecycle operation. */
export function deletedRecordSummary(
  doc: Record<string, unknown>,
  brandId: unknown,
  translate: (key: string) => string
): Record<string, unknown> {
  const snapshot = doc.deletedRecordMetadata as { metaMetadata?: { type?: unknown } } | undefined;
  const recordType = typeof snapshot?.metaMetadata?.type === 'string' ? snapshot.metaMetadata.type : '';
  const key = `${recordType}-title`;
  const label = recordType ? translate(key) : '';
  const actor = doc.deletedBy as { brandId?: unknown; id?: unknown; username?: unknown } | undefined;
  let deletedBy = null;
  if (actor && typeof brandId === 'string' && brandId.length > 0 && brandId.trim() === brandId && actor.brandId === brandId) {
    const { id, username } = actor;
    deletedBy = {
      ...(typeof id === 'string' ? { id } : {}),
      ...(typeof username === 'string' ? { username } : {}),
    };
  }
  return {
    recordType,
    ...(label && label !== key ? { recordTypeLabel: label } : {}),
    deletedBy,
  };
}
