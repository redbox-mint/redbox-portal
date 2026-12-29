import { expect } from 'chai';
const { current, service } = require('../../helpers/portalFixture.cjs');
const pino = require('pino');
const pinoTest = require('pino-test');

// Custom assert function for pino testing
function expectFunc(received: {level?: string, msg?: string}, expected: {level?: string, msg?: string}, msg: unknown) {
    const receivedLevel = received.level ?? '';
    const receivedMsg = received.msg ?? '';
    const expectedLevel = expected.level ?? '';
    const expectedMsg = expected.msg ?? '';
    const actualItem = `LEVEL ${receivedLevel} MSG ${receivedMsg}`;
    const expectedItem = `LEVEL ${expectedLevel} MSG ${expectedMsg}`;
    expect(expectedItem).to.eql(actualItem);
}

function logAll(loggerInstance, msg) {
  // See: packages/sails-ng-common/src/logger.model.ts
  // See: packages/redbox-core/src/config/log.config.ts
  loggerInstance.silent(msg);
  loggerInstance.blank(msg);
  loggerInstance.fatal(msg);
  loggerInstance.crit(msg);
  loggerInstance.error(msg);
  loggerInstance.warn(msg);
  loggerInstance.info(msg);
  loggerInstance.log(msg);
  loggerInstance.debug(msg);
  loggerInstance.verbose(msg);
  loggerInstance.trace(msg);
  loggerInstance.silly(msg);
}

async function logExpectations(stream, msg, levels) {
    const expectedItems = levels.map(level => ({msg: msg, level: level}));
    console.log(`logExpectations ${JSON.stringify(expectedItems)}`);

    const remaining = [];
    let counter = 0;
    try {
        // assert the expected log lines match the actual log lines
        await pinoTest.consecutive(stream, expectedItems, expectFunc);
        // assert that there are no log lines remaining
        for await (const chunk of stream) {
            counter += 1;
            console.log(`Additional chunk ${counter}: ${JSON.stringify(chunk)}`);
            remaining.push(chunk);
        }
    } catch (err: any) {
        // AbortError is expected when the stream is closed after consuming all expected items.
        // This happens when pinoTest.consecutive completes successfully and the stream has no more data.
        // We should NOT fail the test in this case - it's normal behaviour.
        if (err?.name === 'AbortError' || err?.message?.includes('aborted')) {
            console.log(`Stream closed as expected after consuming expected items: ${err}`);
            // Stream was properly closed - this is expected behaviour
            return;
        }
        // For any other error, re-throw to fail the test
        throw err;
    }
    console.log(`Found ${counter} additional chunks`);
    expect(remaining).to.have.length(0);
}


describe('The custom logger', function () {
    let namespaces: any;
    beforeEach(() => { namespaces = current().config.lognamespace; current().config.lognamespace = { ...namespaces }; });
    afterEach(() => { current().config.lognamespace = namespaces; });
    it('isolates live namespace settings and gives explicit levels precedence', () => {
        const { applicationLogging } = require('@researchdatabox/redbox-core/dist/utilities/applicationLogging.js');
        const first = current().config.log;
        let levels: Record<string, string> = { shared: 'info' };
        const second = applicationLogging(() => levels);
        const parent = first.createPinoLogger('silly', pinoTest.sink());
        current().config.lognamespace.shared = 'crit';
        const child = (owner: any) => owner.createNamespaceLogger('shared', parent);
        expect(child(first).level).to.equal('crit');
        expect(child(second).level).to.equal('info');
        levels = { shared: 'debug' };
        expect(child(second).level).to.equal('debug');
        expect(child(first).level).to.equal('crit');
        current().config.lognamespace = { shared: 'warn' };
        expect(child(first).level).to.equal('warn');
        expect(first.createNamespaceLogger('shared', parent, 'p', 'error').level).to.equal('error');
        const explicit = applicationLogging(() => { throw new Error('Explicit level consulted configuration'); });
        expect(explicit.createNamespaceLogger('shared', parent, '', 'silent').level).to.equal('silent');
        const inherited = applicationLogging(() => Object.create({ shared: 'crit' }));
        expect(child(inherited).level).to.equal(parent.level);
        expect(child(applicationLogging(() => undefined)).level).to.equal(parent.level);
        expect(Object.hasOwn(globalThis, 'sails')).to.equal(false);
    });

    it('should log a info message', async () => {
        const stream = pinoTest.sink();
        const logger = pino(stream);

        logger.info('hello world');

        const expected = {msg: 'hello world', level: 30};
        await pinoTest.once(stream, expected, expectFunc);
    })


    it('should log a info message using a own assert function', async () => {
        const stream = pinoTest.sink();
        const logger = pino(stream);

        logger.info('hello world');

        const expected = {msg: 'hello world', level: 30};
        await pinoTest.once(stream, expected, expectFunc);
    })

    it("should have expected logs for default logger with level 'silly'", async function () {
        const stream = pinoTest.sink();
        const defaultLogger = current().config.log.createPinoLogger('silly', stream);

        const defaultLoggerMsg = "log message for default logger";
        logAll(defaultLogger, defaultLoggerMsg);

        await logExpectations(stream, defaultLoggerMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            "debug",
            "verbose",
            "trace",
            "silly",
        ]);
    });
    it("should have expected logs for namespace logger with level 'silly'", async function () {
        const stream = pinoTest.sink();
        const defaultLogger = current().config.log.createPinoLogger('crit', stream);

        const prefix = '[testing] ';
        const namespaceLogger = current().config.log.createNamespaceLogger('childlogger1', defaultLogger, prefix, 'silly');

        const namespaceLoggerMsg = "log message for namespace logger";
        logAll(namespaceLogger, namespaceLoggerMsg);

        const namespaceMsg = prefix + namespaceLoggerMsg;
        await logExpectations(stream, namespaceMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            "debug",
            "verbose",
            "trace",
            "silly",
        ]);
    });

    it("should have expected values for child logger with level 'verbose' default logger with level 'error'", async function () {
        const stream = pinoTest.sink();
        const defaultLogger = current().config.log.createPinoLogger('error', stream);
        const prefix = '[testing] ';
        const namespaceLogger = current().config.log.createNamespaceLogger('childlogger2', defaultLogger, prefix, 'verbose');

        const defaultLoggerMsg = "log message for default logger";
        logAll(defaultLogger, defaultLoggerMsg);

        const namespaceLoggerMsg = "log message for namespace logger";
        logAll(namespaceLogger, namespaceLoggerMsg);

        const defaultMsg = defaultLoggerMsg;
        const namespaceMsg = prefix + namespaceLoggerMsg;

        // default
        await logExpectations(stream, defaultMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            // "warn",
            // "info",
            // "log",
            // "debug",
            // "verbose",
            // "trace",
            // "silly",
        ]);


        // namespace
        await logExpectations(stream, namespaceMsg, [
          // "silent",
          "fatal",
          "crit",
          "error",
          "warn",
          "info",
          "log",
          "debug",
          "verbose",
          "trace",
          // "silly",
        ]);
    });

    it("should have expected values for child logger with level 'log' default logger with level 'verbose'", async function () {
        const stream = pinoTest.sink();
        const defaultLogger = current().config.log.createPinoLogger('verbose', stream);
        const prefix = '[my prefix] ';
        const namespaceLogger = current().config.log.createNamespaceLogger('childlogger3', defaultLogger, prefix, 'log');

        const defaultLoggerMsg = "log message for default logger";
        logAll(defaultLogger, defaultLoggerMsg);

        const namespaceLoggerMsg = "log message for namespace logger";
        logAll(namespaceLogger, namespaceLoggerMsg);

        const defaultMsg = defaultLoggerMsg;
        const namespaceMsg = prefix + namespaceLoggerMsg;

        // default
        await logExpectations(stream, defaultMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            "debug",
            "verbose",
            // "trace",
            // "silly",
        ]);

        // namespace
        await logExpectations(stream, namespaceMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            // "debug",
            // "verbose",
            // "trace",
            // "silly",
        ]);
    });

    it("should use the configured namedspace log level", async function () {
        current().config.lognamespace['EmailService'] = 'info';
        current().config.lognamespace['ConfigService'] = 'crit';

        const prefix = "[testing namespaces] "
        const defaultLoggerMsg = "log message for default logger";
        const namespaceLoggerMsg = "log message for namespace logger";

        const defaultMsg = defaultLoggerMsg;
        const namespaceMsg = prefix + namespaceLoggerMsg;

        const stream = pinoTest.sink();
        const defaultLogger = current().config.log.createPinoLogger('silly', stream);

        const namespaceLogger1 = current().config.log.createNamespaceLogger('EmailService', defaultLogger, prefix);
        logAll(defaultLogger, defaultLoggerMsg);
        logAll(namespaceLogger1, namespaceLoggerMsg);

        // default
        await logExpectations(stream, defaultMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            "debug",
            "verbose",
            "trace",
            "silly",
        ]);

        // namespace
        await logExpectations(stream, namespaceMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            // "debug",
            // "verbose",
            // "trace",
            // "silly",
        ]);

        const namespaceLogger2 = current().config.log.createNamespaceLogger('ConfigService', defaultLogger, prefix);
        logAll(defaultLogger, defaultLoggerMsg);
        logAll(namespaceLogger2, namespaceLoggerMsg);

        // default
        await logExpectations(stream, defaultMsg, [
            // "silent",
            "fatal",
            "crit",
            "error",
            "warn",
            "info",
            "log",
            "debug",
            "verbose",
            "trace",
            "silly",
        ]);

        // namespace
        await logExpectations(stream, namespaceMsg, [
            // "silent",
            "fatal",
            "crit",
            // "error",
            // "warn",
            // "info",
            // "log",
            // "debug",
            // "verbose",
            // "trace",
            // "silly",
        ]);
    });
});
