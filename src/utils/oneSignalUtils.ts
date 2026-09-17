import { Injectable, Logger } from '@nestjs/common';
import { oneSignalConfig } from '../config/oneSignalConfig';
import { errorMessage, errorStack } from './errorUtils';

export interface NotifyInput {
  externalUserId: string;
  heading: string;
  content: string;
  data: Record<string, unknown>;
}

@Injectable()
export class OneSignalService {
  private readonly logger = new Logger(OneSignalService.name);
  private readonly config = oneSignalConfig();

  // Never throws - a push failure must never break the caller's transaction.
  async notify(input: NotifyInput): Promise<void> {
    if (!this.config.appId || !this.config.apiKey) {
      this.logger.warn(
        `OneSignal not configured; skipping push for userId=${input.externalUserId}`,
      );
      return;
    }

    try {
      const res = await fetch(`${this.config.apiBaseUrl}/notifications`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Key ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          app_id: this.config.appId,
          include_aliases: { external_id: [input.externalUserId] },
          target_channel: 'push',
          headings: { en: input.heading },
          contents: { en: input.content },
          data: input.data,
        }),
        signal: AbortSignal.timeout(5000),
      });

      if (!res.ok) {
        this.logger.error(
          `OneSignal notify failed userId=${input.externalUserId} status=${res.status} body=${await res.text()}`,
        );
        return;
      }

      const body = (await res.json()) as { id?: string; errors?: unknown };
      this.logger.log(
        `OneSignal notify sent userId=${input.externalUserId} notificationId=${body.id || '(none - no matching subscriber)'}`,
      );
    } catch (error) {
      this.logger.error(
        `OneSignal notify error userId=${input.externalUserId}: ${errorMessage(error)}`,
        errorStack(error),
      );
    }
  }
}
