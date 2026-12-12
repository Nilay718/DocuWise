import axios from 'axios';
import config from '../config/index.js';
import logger from '../utils/logger.js';

class AIServiceClient {
  constructor() {
    const headers = { 'Content-Type': 'application/json' };
    if (config.aiService.apiKey) {
      headers['X-Internal-API-Key'] = config.aiService.apiKey;
    }

    this.client = axios.create({
      baseURL: config.aiService.url,
      timeout: 120000,  // 2 min for processing
      headers
    });
  }
  
  async processDocument(data) {
    try {
      const response = await this.client.post('/process', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - processDocument failed:', error.message);
      throw error;
    }
  }
  
  async search(data) {
    try {
      const response = await this.client.post('/search', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - search failed:', error.message);
      throw error;
    }
  }
  
  async chat(data) {
    try {
      const response = await this.client.post('/chat', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - chat failed:', error.message);
      throw error;
    }
  }
  
  async summarize(data) {
    try {
      const response = await this.client.post('/chat/summarize', data);
      return response.data;
    } catch (error) {
      logger.error('AI Service - summarize failed:', error.message);
      throw error;
    }
  }
  
  async deleteDocument(documentId) {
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

  async health() {
    try {
      const response = await this.client.get('/health');
      return response.data;
    } catch (error) {
      return { status: 'unavailable', error: error.message };
    }
  }
}

export default new AIServiceClient();
