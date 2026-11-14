import { Injectable, Logger } from '@nestjs/common';
import { telegramConfig } from '../config/telegram.config';
export interface PaymentNotice {
  subscriptionId: string;
  userId?: string;
  paymentId?: string;
  amount?: number | string;
  currency?: string;
  planName?: string;
  tokens?: number | string;
  receipt?: { buffer: Buffer; mimetype: string; filename: string };
}

@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);
  private readonly token?: string;
  private readonly chatId?: string;
  private readonly threadId?: number;   

  constructor() {
    const { botToken, chatId, threadId } = telegramConfig();
    this.token = botToken;
    this.chatId = chatId;
    this.threadId = threadId;

    if (!this.token || !this.chatId) {
      this.logger.warn('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set: notifications disabled');
    }
  }

  //main logic
  //n can has field paymentnotice to store data
  async notifyPayment(n: PaymentNotice): Promise<void> {
    if (!this.token || !this.chatId) return;

    const text = [
      '💰 New payment submitted',
      n.planName ? `Plan: ${n.planName}` : null,
      n.amount !== undefined ? `Amount: ${n.amount}${n.currency ? ` ${n.currency}` : ''}` : null,
      n.tokens !== undefined ? `Tokens: ${n.tokens}` : null,
      `User_ID: ${n.userId ?? '-'}`,
      `Subscription_ID: ${n.subscriptionId}`,
      n.paymentId ? `Payment_ID: ${n.paymentId}` : null,
    ]
      //if the data null filter it(send nothing to telegram)
      .filter((line) => line !== null)
      .join('\n');

    //image user store
    try {
      if (n.receipt) {
        const isImage = n.receipt.mimetype.startsWith('image/');
        const form = new FormData();
        form.append('chat_id', this.chatId);
        if (this.threadId) form.append('message_thread_id', String(this.threadId));
        form.append('caption', text);
        form.append(
          isImage ? 'photo' : 'document',
          new Blob([new Uint8Array(n.receipt.buffer)], { type: n.receipt.mimetype }),
          n.receipt.filename,
        );
        await this.call(isImage ? 'sendPhoto' : 'sendDocument', form);
      } else {
        await this.call(
          'sendMessage',
          JSON.stringify({
            chat_id: this.chatId,
            ...(this.threadId ? { message_thread_id: Number(this.threadId) } : {}),
            text,
          }),
          { 'Content-Type': 'application/json' },
        );
      }
    } catch (err) {
      this.logger.warn(`Telegram notify failed: ${(err as Error).message}`);
    }
  }

  //helper to test if the bot work or not
  private async call(method: string, body: BodyInit, headers?: Record<string, string>) {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers,
      body,
    });
    if (!res.ok) throw new Error(`Telegram ${res.status}: ${await res.text()}`);
  }
}