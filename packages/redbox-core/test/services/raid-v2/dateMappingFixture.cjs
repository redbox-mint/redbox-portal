const { readFileSync } = require('node:fs');
const { deserialize } = require('node:v8');
const { Effect, Layer } = require('effect');
const { makeMappingLayer } = require('../../../dist-test/redbox-core/src/services/raid-v2/mapping');
const {
  RaidConfigTag,
  RaidMappingTag,
  RaidRunContextTag,
} = require('../../../dist-test/redbox-core/src/services/raid-v2/tags');

const { config, runContext, metadata, fields } = deserialize(readFileSync(0));
const context = Layer.merge(Layer.succeed(RaidConfigTag, config), Layer.succeed(RaidRunContextTag, runContext));
const layer = makeMappingLayer().pipe(Layer.provide(context));

const run = Effect.gen(function* () {
  const mapper = yield* RaidMappingTag;
  return yield* mapper.map({ metadata }, fields, {});
}).pipe(Effect.provide(layer));

Effect.runPromise(run).then(
  result => process.stdout.write(JSON.stringify(result)),
  error => {
    console.error(error);
    process.exitCode = 1;
  }
);
