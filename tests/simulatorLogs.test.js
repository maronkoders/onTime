const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const logger = require('../utils/logger');

describe('Simulator Live Log Ring Buffer', () => {
  beforeEach(() => {
    logger.clearLogs();
  });

  it('captures info, warn, and error logs and filters issues cleanly', () => {
    logger.info('Simulator test info');
    logger.warn('Simulator test warning');
    logger.error('Simulator test failure');

    const all = logger.getRecentLogs({ level: 'all', limit: 50 });
    assert.equal(all.length, 3);

    const issues = logger.getRecentLogs({ level: 'issues', limit: 50 });
    assert.equal(issues.length, 2);
    assert.equal(issues[0].level, 'warn');
    assert.equal(issues[1].level, 'error');

    const counts = logger.getLogCounts();
    assert.equal(counts.errorCount, 1);
    assert.equal(counts.warnCount, 1);
    assert.equal(counts.total, 3);
  });

  it('clears buffer cleanly', () => {
    logger.error('Temporary error');
    assert.equal(logger.getLogCounts().errorCount, 1);
    logger.clearLogs();
    assert.equal(logger.getLogCounts().total, 0);
  });

  it('POST /simulator/session/clear clears active user session for normalized phone', async () => {
    const path = require('node:path');
    const cleared = [];
    const sessionPath = require.resolve(path.join(__dirname, '..', 'services', 'session.js'));
    require.cache[sessionPath] = {
      id: sessionPath,
      filename: sessionPath,
      loaded: true,
      exports: {
        clearSession: async (phone) => { cleared.push(phone); },
      },
    };
    const simRouterPath = require.resolve(path.join(__dirname, '..', 'routes', 'simulator.js'));
    delete require.cache[simRouterPath];
    const simRouter = require('../routes/simulator');

    const layer = simRouter.stack.find(
      (l) => l.route && l.route.path === '/session/clear' && l.route.methods.post
    );
    assert.ok(layer, 'POST /session/clear route should exist');
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;

    let responseBody = null;
    await handler(
      { body: { phone: '263775635191' } },
      {
        status() { return this; },
        json(payload) { responseBody = payload; return this; },
      }
    );

    assert.deepEqual(cleared, ['+263775635191']);
    assert.deepEqual(responseBody, { ok: true, phone: '+263775635191' });
  });
});
