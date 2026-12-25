import { randomUUID } from 'node:crypto';
import { AgendaQueue, prepareAgendaIndexes } from '@researchdatabox/redbox-core/queues';
const { current, service } = require('../../helpers/portalFixture.cjs');

// Use the production transport for cleanup too, including any URI selected by the owner.
class SuiteQueue extends AgendaQueue {
  connection(options: { collection: string }) {
    return this.database(options);
  }
}


describe('The Agenda Queue Service', function () {
  let resolveProcessedTestData: ((data: string) => void) | null = null;

  const options = { collection: 'expressAgenda_' + randomUUID(), backend: 'mongodb' as const, processEvery: '1 second' };
  let queue: SuiteQueue | undefined;
  let drop: (() => Promise<boolean>) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  before(async function () {
    this.timeout(90000);
    const { owner, log } = current();
    if (!(service('AgendaQueueService') instanceof AgendaQueue)) throw new Error('Unexpected portal queue');
    queue = new SuiteQueue({ owner, log, config: { options, jobs: [] }, handler: () => undefined });
    const db = await queue.connection(options);
    const collection = await db.createCollection(options.collection);
    drop = () => collection.drop();
    await prepareAgendaIndexes(owner, options, 'ensure');
    await queue.initialize();
    queue.defineJob('testJob', null, async job => {
      let data = job.attrs.data;
      if (resolveProcessedTestData && data === 'Test data') {
        resolveProcessedTestData(data);
      }
      log.debug(`Received ${data}`)
    });
    await queue.activate();
  });

  after(async function () {
    this.timeout(90000);
    clearTimeout(timeout);
    resolveProcessedTestData = null;
    if (queue) {
      queue.quiesce();
      await queue.close();
    }
    if (drop) await drop();
  });

  it("Send a job and check it's executed", async function () {
    this.timeout(90000);

    const processed = new Promise<string>((resolve, reject) => {
      timeout = setTimeout(() => {
        resolveProcessedTestData = null;
        reject(new Error('Timed out waiting for testJob to finish processing in Agenda queue.'));
      }, 60000);

      resolveProcessedTestData = (data) => {
        clearTimeout(timeout);
        resolveProcessedTestData = null;
        resolve(data);
      };
    });

    const [processedData] = await Promise.all([
      processed,
      queue!.now('testJob', 'Test data'),
    ]);
    const result = await queue!.jobs({ name: { $in: ['testJob'] } });
    if (!result.jobs.some(job => job.name === 'testJob' && job.data === 'Test data')) {
      throw new Error('Expected the Mongo queue query to include the submitted test job.');
    }
    if (processedData !== 'Test data') {
      throw new Error(`Expected testJob to process 'Test data', received '${processedData}'.`);
    }
  });


});
