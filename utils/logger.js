const { EventEmitter } = require('events');
const winston = require('winston');
const Transport = require('winston-transport');

const MAX_LOG_BUFFER = 250;
const logBuffer = [];
const logEmitter = new EventEmitter();
logEmitter.setMaxListeners(50);
let nextLogId = 1;

class MemoryRingTransport extends Transport {
  log(info, callback) {
    setImmediate(() => this.emit('logged', info));

    const entry = {
      id: nextLogId++,
      timestamp: info.timestamp || new Date().toISOString().replace('T', ' ').slice(0, 19),
      level: String(info.level || 'info').toLowerCase(),
      message: typeof info.message === 'string' ? info.message : JSON.stringify(info.message),
      stack: info.stack || null,
    };

    logBuffer.push(entry);
    if (logBuffer.length > MAX_LOG_BUFFER) {
      logBuffer.shift();
    }
    logEmitter.emit('log', entry);
    callback();
  }
}

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.printf(({ timestamp, level, message, stack, ...meta }) => {
      let log = `${timestamp} [${level.toUpperCase()}] ${message}`;
      if (stack) log += `\n${stack}`;
      if (Object.keys(meta).length) log += ` ${JSON.stringify(meta)}`;
      return log;
    })
  ),
  transports: [
    new winston.transports.Console(),
    new MemoryRingTransport(),
  ],
});

logger.getRecentLogs = ({ level = 'all', limit = 100 } = {}) => {
  const safeLimit = Math.min(MAX_LOG_BUFFER, Math.max(1, Number(limit) || 100));
  const normalizedLevel = String(level || 'all').toLowerCase();
  const filtered = logBuffer.filter((entry) => {
    if (normalizedLevel === 'error') return entry.level === 'error';
    if (normalizedLevel === 'warn' || normalizedLevel === 'issues') {
      return entry.level === 'error' || entry.level === 'warn';
    }
    return true;
  });
  return filtered.slice(-safeLimit);
};

logger.getLogCounts = () => {
  let errorCount = 0;
  let warnCount = 0;
  for (const entry of logBuffer) {
    if (entry.level === 'error') errorCount++;
    else if (entry.level === 'warn') warnCount++;
  }
  return { errorCount, warnCount, total: logBuffer.length };
};

logger.clearLogs = () => {
  logBuffer.length = 0;
};

logger.logEmitter = logEmitter;

module.exports = logger;
