const redisService = require('../services/redis.service');

/**
 * Request Deduplication Middleware
 * Prevents duplicate simultaneous requests for the same resource
 * Uses Redis distributed lock
 */
// Just long enough for requests that were waiting on the lock
const SHARED_RESPONSE_TTL_SECONDS = 5;

const inflightRequests = new Map(); // Local cache for same-instance deduplication

function createDedupeMiddleware(keyGenerator, ttlMs = 5000) {
  return async (req, res, next) => {
    const key = keyGenerator(req);
    if (!key) return next();
    
    const lockKey = `dedupe:${key}`;
    
    // Check local in-flight first (fast)
    if (inflightRequests.has(key)) {
      const shared = await inflightRequests.get(key);
      // Only successful responses are shared; otherwise run the request normally
      if (shared) return res.json(shared);
    }
    
    // Try to acquire distributed lock (single-instance setups run without Redis)
    if (redisService.isReady) {
      const lockAcquired = await redisService.acquireLock(lockKey, Math.ceil(ttlMs / 1000));
      if (!lockAcquired) {
        // Another instance is processing - wait and retry
        // Wait for lock to be released (poll)
        const maxWait = ttlMs;
        const startTime = Date.now();
        
        while (Date.now() - startTime < maxWait) {
          await new Promise(r => setTimeout(r, 50));
          if (!await redisService.client.exists(`lock:${lockKey}`)) {
            break;
          }
        }
        
        // Try to get cached result after lock released
        const cached = await redisService.get(`cache:${key}`);
        if (cached) {
          return res.json(cached);
        }
      }
    }
    const originalJson = res.json.bind(res);
    let responseData = null;
    
    res.json = (data) => {
      responseData = data;
      return originalJson(data);
    };
    
    let resolveInflight;
    const inflight = new Promise((resolve) => { resolveInflight = resolve; });
    inflightRequests.set(key, inflight);
    
    // 'close' fires after a normal finish and also when the client disconnects midway
    res.on('close', () => {
      const result = res.writableFinished && res.statusCode === 200 ? responseData : null;
      if (result && redisService.isReady) {
        redisService.set(`cache:${key}`, result, SHARED_RESPONSE_TTL_SECONDS).catch(() => {});
      }
      redisService.releaseLock(lockKey).catch(() => {});
      if (inflightRequests.get(key) === inflight) inflightRequests.delete(key);
      resolveInflight(result);
    });
    
    next();
  };
}

module.exports = { createDedupeMiddleware };
