/** Traverse exact storage keys without Mongo's implicit flattening through arrays. */
export function storedValue(tokens: readonly string[]): unknown {
  return tokens.reduce<unknown>(
    (input, field) => ({
      $let: {
        vars: { parent: input },
        in: {
          $cond: [
            { $eq: [{ $type: '$$parent' }, 'object'] },
            { $getField: { input: '$$parent', field: { $literal: field } } },
            null,
          ],
        },
      },
    }),
    '$$ROOT'
  );
}
