import axios from 'axios';
import net from 'net';
import config from '../config/index.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

const isPrivateOrLoopbackIp = (host) => {
  const clean = String(host || '').replace(/^\[|\]$/g, '').toLowerCase();
  const ipType = net.isIP(clean);
  if (ipType === 4) {
    const [a, b] = clean.split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (ipType === 6) {
    return (
      clean === '::1' ||
      clean === '::' ||
      clean.startsWith('fc') ||
      clean.startsWith('fd') ||
      clean.startsWith('fe80:')
    );
  }
  return false;
};

export const shouldBypassProxyForTarget = (targetUrl, configuredInternalUrl = config.aiService.url) => {
  if (!targetUrl) return false;
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }

  const hostname = (parsed.hostname || '').toLowerCase();
  if (!hostname) return false;

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    !hostname.includes('.') ||
    isPrivateOrLoopbackIp(hostname)
  ) {
    return true;
  }

  if (configuredInternalUrl) {
    try {
      const configuredHost = new URL(configuredInternalUrl).hostname.toLowerCase();
      if (configuredHost && hostname === configuredHost) {
        return true;
      }
    } catch {
      // Ignore malformed override string
    }
  }

  return false;
};

class AIServiceClient {
  constructor() {
    const headers = { 'Content-Type': 'application/json' };
    if (config.aiService.apiKey) {
      headers['X-Internal-API-Key'] = config.aiService.apiKey;
    }

    this.client = axios.create({
      baseURL: config.aiService.url,
      timeout: config.aiService.requestTimeoutMs || 90000,
      headers
    });

    this.client.interceptors.request.use((reqConfig) => {
      if (reqConfig.proxy === undefined) {
        let resolvedUrl = reqConfig.url || '';
        try {
          resolvedUrl = reqConfig.baseURL
            ? new URL(reqConfig.url || '', reqConfig.baseURL).toString()
            : resolvedUrl;
        } catch {
          resolvedUrl = reqConfig.baseURL || resolvedUrl;
        }
        if (shouldBypassProxyForTarget(resolvedUrl, config.aiService.url)) {
          reqConfig.proxy = false;
        }
      }
      return reqConfig;
    });
  }

  _assertKeyConfiguredIfProduction() {
    const isProd = process.env.NODE_ENV === 'production' || config.env === 'production';
    const configuredKey = String(
      this.client?.defaults?.headers?.['X-Internal-API-Key'] ??
      process.env.AI_SERVICE_API_KEY ??
      config.aiService.apiKey ??
      ''
    ).trim();

    if (isProd && !configuredKey) {
      throw new ApiError(503, 'AI service internal authentication is not configured', 'AI_SERVICE_MISCONFIGURED');
    }
  }
  
  async processDocument(data) {
    this._assertKeyConfiguredIfProduction();
    try {
      const response = await this.client.post('/process', data, {
        timeout: config.aiService.processTimeoutMs || 150000,
      });
      return response.data;
    } catch (error) {
      logger.error('AI Service - processDocument failed:', error.message);
      throw error;
    }
  }
  
  async search(data) {
    this._assertKeyConfiguredIfProduction();
    try {
      const response = await this.client.post('/search', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - search failed:', error.message);
      throw error;
    }
  }
  
  async chat(data) {
    this._assertKeyConfiguredIfProduction();
    try {
      const response = await this.client.post('/chat', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - chat failed:', error.message);
      throw error;
    }
  }
  
  async summarize(data) {
    this._assertKeyConfiguredIfProduction();
    try {
      const response = await this.client.post('/chat/summarize', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - summarize failed:', error.message);
      throw error;
    }
  }
  
  async deleteDocument(documentId) {
    this._assertKeyConfiguredIfProduction();
    try {
      const response = await this.client.delete(`/process/${documentId}`);
      if (!response.data || response.data.success !== true) {
        throw new Error(response.data?.error || 'AI service document deletion reported failure');
      }
      return response.data;
    } catch (error) {
      logger.error(`AI Service - deleteDocument failed for ${documentId}:`, error.message);
      throw error;
    }
  }

  async cleanupUserData(ownerId, documentIds = [], { rebuildBm25 = true } = {}) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/process/cleanup-user', {
      owner_id: String(ownerId),
      document_ids: Array.isArray(documentIds) ? documentIds.map(String) : [],
      rebuild_bm25: Boolean(rebuildBm25),
    });
    if (!response.data || response.data.success !== true) {
      throw new Error(response.data?.error || 'AI service user cleanup reported failure');
    }
    return response.data;
  }

  async backfillWorkspaces(mappings = [], { dryRun = false, rebuildBm25 = true } = {}) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/process/backfill-workspace', {
      mappings: mappings.map((m) => ({
        owner_id: String(m.ownerId ?? m.owner_id),
        workspace_id: String(m.workspaceId ?? m.workspace_id),
      })),
      dry_run: Boolean(dryRun),
      rebuild_bm25: Boolean(rebuildBm25),
    });
    return response.data;
  }

  async getCollectionStatus() {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.get('/process/collections/status');
    return response.data;
  }

  async prepareCollection(targetCollection = null) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/process/collections/prepare', {
      target_collection: targetCollection || null,
    });
    return response.data;
  }

  async verifyCollection(collectionName) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.get(`/process/collections/${encodeURIComponent(collectionName)}/verify`);
    return response.data;
  }

  async switchCollectionAlias({ targetCollection, aliasName = null, dropLegacyCollection = false, rebuildBm25 = true }) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/process/collections/switch-alias', {
      target_collection: targetCollection,
      alias_name: aliasName,
      drop_legacy_collection: Boolean(dropLegacyCollection),
      rebuild_bm25: Boolean(rebuildBm25),
    });
    return response.data;
  }

  async getProcessingStage(documentId) {
    if (!documentId) return null;
    try {
      const response = await this.client.get(`/process/stage/${encodeURIComponent(String(documentId))}`, {
        timeout: 800,
      });
      return response.data?.stage || null;
    } catch {
      return null;
    }
  }

  async inspectStudioDocument(data) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/studio/inspect-document', data, {
      timeout: config.aiService.requestTimeoutMs || 90000,
    });
    return response.data;
  }

  async buildStudioDocument(data) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/studio/build-document', data, {
      timeout: config.aiService.requestTimeoutMs || 90000,
    });
    return response.data;
  }

  async writingAssist(data) {
    this._assertKeyConfiguredIfProduction();
    const response = await this.client.post('/studio/writing-assist', data, {
      timeout: config.aiService.requestTimeoutMs || 90000,
    });
    return response.data;
  }

  async health() {
    try {
      const response = await this.client.get('/health', { timeout: 5000 });
      return response.data;
    } catch (error) {
      return { status: 'unavailable', error: error.message };
    }
  }
}

export const classifyUpstreamAiError = (
  err,
  payload = null,
  defaultMessage = 'Unable to process your request right now. Please try again.'
) => {
  if (err instanceof ApiError) return err;

  const upstreamStatus = err?.response?.status;
  const responseData = err?.response?.data || payload || {};
  const errorCode = responseData?.error_code;
  const axiosCode = err?.code;
  const rawRetryAfter =
    err?.response?.headers?.['retry-after'] ??
    err?.response?.headers?.['Retry-After'] ??
    responseData?.retry_after;
  const parsedRetry = Number(rawRetryAfter);
  const retryAfterSeconds = Number.isFinite(parsedRetry) && parsedRetry > 0
    ? Math.min(60, Math.ceil(parsedRetry))
    : null;

  if (upstreamStatus === 429 || errorCode === 'AI_RATE_LIMITED') {
    return new ApiError(
      429,
      'The AI service is receiving too many requests right now. Please wait a moment and try again.',
      'AI_RATE_LIMITED',
      true,
      '',
      null,
      retryAfterSeconds || 5
    );
  }

  if (
    upstreamStatus === 504 ||
    errorCode === 'AI_PROVIDER_TIMEOUT' ||
    axiosCode === 'ECONNABORTED' ||
    axiosCode === 'ETIMEDOUT'
  ) {
    return new ApiError(
      504,
      'The AI service timed out while generating a response. Please try again.',
      'AI_PROVIDER_TIMEOUT'
    );
  }

  if (upstreamStatus === 502 || errorCode === 'AI_EMPTY_RESPONSE') {
    return new ApiError(
      502,
      'The AI service returned an empty response. Please try again.',
      'AI_EMPTY_RESPONSE'
    );
  }

  if (
    upstreamStatus === 503 ||
    errorCode === 'AI_PROVIDER_UNAVAILABLE' ||
    axiosCode === 'ECONNREFUSED' ||
    axiosCode === 'ENOTFOUND' ||
    (err && !err.response)
  ) {
    return new ApiError(
      503,
      'The AI service is temporarily unavailable. Please try again in a moment.',
      'AI_PROVIDER_UNAVAILABLE'
    );
  }

  return new ApiError(502, defaultMessage, errorCode || 'AI_PROCESSING_ERROR');
};

export default new AIServiceClient();
