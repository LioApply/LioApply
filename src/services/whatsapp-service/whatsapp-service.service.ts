import { Injectable, Logger } from '@nestjs/common';
import { CreateInstanceDto } from '../../interfaces/ICreateInstanceDTO/icreateinstancedto.interface';
import {
  SendMediaDocumentDTO,
  SendMessageDTO,
} from '../../interfaces/SendMessageDTO';
import { getEvolutionApiKey, getEvolutionBaseUrl } from '../../utils/evolution';

@Injectable()
export class WhatsappService {
  private readonly logger = new Logger(WhatsappService.name);

  async createInstance(data: CreateInstanceDto) {
    this.logger.log(
      `Creating instance at: ${this.getBaseUrl()}/instance/create`,
    );
    return this.request('POST', '/instance/create', 'Erro ao criar instância', {
      integration: 'WHATSAPP-BAILEYS',
      ...data,
    });
  }

  async connectInstance(instanceName: string) {
    this.logger.log(
      `Connecting instance: ${instanceName} at ${this.getBaseUrl()}/instance/connect/${instanceName}`,
    );
    return this.request(
      'GET',
      `/instance/connect/${instanceName}`,
      'Erro ao conectar instância',
    );
  }

  async sendMessage(message: SendMessageDTO) {
    const endpoint = `/message/sendText/${message.instanceName}`;
    this.logger.log(
      `📤 Enviando mensagem para: ${this.getBaseUrl()}${endpoint}`,
    );
    const result = await this.request(
      'POST',
      endpoint,
      'Falha ao enviar mensagem na Evolution API',
      message,
    );
    this.logger.log('✅ Mensagem enviada com sucesso!');
    return result;
  }

  async sendMediaDocument(mediaDto: SendMediaDocumentDTO) {
    const endpoint = `/message/sendMedia/${mediaDto.instanceName}`;
    this.logger.log(
      `📤 Enviando documento PDF (${mediaDto.fileName}) para: ${this.getBaseUrl()}${endpoint}`,
    );
    const result = await this.request(
      'POST',
      endpoint,
      'Falha ao enviar documento PDF na Evolution API',
      {
        number: mediaDto.number,
        mediatype: 'document',
        mimetype: 'application/pdf',
        caption: mediaDto.caption || '',
        media: mediaDto.base64Pdf.replace(/^data:application\/pdf;base64,/, ''),
        fileName: mediaDto.fileName,
      },
    );
    this.logger.log('✅ Documento PDF enviado com sucesso no WhatsApp!');
    return result;
  }

  /** Downloads a WhatsApp media message as base64 via Evolution API. */
  async getBase64FromMediaMessage(
    instanceName: string,
    message: Record<string, unknown>,
  ): Promise<{ base64: string; mimetype?: string }> {
    const endpoint = `/chat/getBase64FromMediaMessage/${encodeURIComponent(instanceName)}`;
    this.logger.log(
      `📥 Baixando mídia via Evolution API: ${this.getBaseUrl()}${endpoint}`,
    );
    const result = await this.request<{ base64?: string; mimetype?: string }>(
      'POST',
      endpoint,
      'Falha ao baixar mídia na Evolution API',
      { message, convertToMp4: false },
    );
    if (!result?.base64) {
      throw new Error('Evolution API não retornou conteúdo base64 da mídia.');
    }
    return {
      base64: result.base64,
      ...(result.mimetype ? { mimetype: result.mimetype } : {}),
    };
  }

  private getBaseUrl = (): string => getEvolutionBaseUrl();

  private async request<T = unknown>(
    method: 'GET' | 'POST',
    endpoint: string,
    errorPrefix: string,
    payload?: unknown,
  ): Promise<T> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl) {
      throw new Error(
        'EVOLUTION_API_URL (ou evolutionApiUrl) não configurada.',
      );
    }
    const apiKey = getEvolutionApiKey();
    if (!apiKey) {
      throw new Error(
        'AUTHENTICATION_API_KEY (ou apiKey) da Evolution API não configurada.',
      );
    }

    try {
      const response = await fetch(`${baseUrl}${endpoint}`, {
        method,
        signal: AbortSignal.timeout(15000),
        headers: {
          apikey: apiKey,
          ...(payload !== undefined
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      });

      const body = await response.text();
      if (!response.ok) {
        const message = `${errorPrefix} (${response.status}): ${body}`;
        this.logger.error(`❌ ${message}`);
        throw new Error(message);
      }
      if (!body) return undefined as T;
      try {
        return JSON.parse(body) as T;
      } catch {
        return body as unknown as T;
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(`❌ Fetch falhou: ${err.message}`, err.stack);
      throw error;
    }
  }
}
