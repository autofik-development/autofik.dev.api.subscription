import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Context, Telegraf } from 'telegraf';

export interface PaymentNotice {
  subscriptionId: string;
  userId?: string;
  paymentId?: string;
  amount?: number | string;
  receipt?: { buffer: Buffer; mimetype: string; filename: string };
}

const REJECT_REASONS: Record<string, string> = {
  '1': 'INVALID_RECEIPT',
  '2': 'AMOUNT_MISMATCH',
  '3': 'DUPLICATE_RECEIPT',
  '4': 'SUSPECTED_FRAUD',
};


const OPTIONAL_ADMIN_HEADERS: Record<string, string> = {
  'service-code': 'ADMIN_SERVICE_CODE',
  'user-context': 'ADMIN_USER_CONTEXT',
  'x-publishable-api-key': 'ADMIN_PUBLISHABLE_API_KEY',
};

@Injectable()
export class TelegramService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelegramService.name);
  private readonly bot: Telegraf;
  private readonly token: string;
  private readonly adminIds: string[];
  private readonly processing = new Set<string>();


  private readonly chatId?: string;
  private readonly threadId?: string;
  private readonly pollingEnabled: boolean;
  private launched = false;

  constructor(private readonly config: ConfigService) {
    this.token = config.getOrThrow<string>('TELEGRAM_BOT_TOKEN');
    this.adminIds = config
      .getOrThrow<string>('TELEGRAM_ADMIN_IDS')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean);

    this.chatId = config.get<string>('TELEGRAM_CHAT_ID')?.trim() || undefined;
    this.threadId = config.get<string>('TELEGRAM_MESSAGE_THREAD_ID')?.trim() || undefined;
    this.pollingEnabled = config.get<string>('TELEGRAM_POLLING', 'true') !== 'false';

    this.bot = new Telegraf(this.token);
  }

  onModuleInit() {
    this.bot.start((ctx) => ctx.reply(`Hello! Your Telegram ID is: ${ctx.from.id}`));

    this.bot.action(/^approve:(.+)$/, (ctx) =>
      this.handleDecision(ctx, 'approve', ctx.match[1]),
    );
    this.bot.action(/^reject:(.+)$/, (ctx) => this.showReasons(ctx, ctx.match[1]));

    this.bot.action(/^rr:([1-4]):(.+)$/, (ctx) =>
      this.handleDecision(ctx, 'reject', ctx.match[2], REJECT_REASONS[ctx.match[1]]),
    );

    this.bot.action(/^back:(.+)$/, (ctx) => this.showMainButtons(ctx, ctx.match[1]));


    if (this.pollingEnabled) {
      this.bot.launch().catch((err) => this.logger.error('Bot failed to start', err));
      this.launched = true;
      this.logger.log('Telegram bot started (polling)');
    } else {
      this.logger.log('Telegram polling disabled: send-only mode (buttons will not work here)');
    }
  }

  onModuleDestroy() {
    if (this.launched) this.bot.stop('shutdown');
  }

  private isAdmin(ctx: Context): boolean {
    return !!ctx.from && this.adminIds.includes(String(ctx.from.id));
  }

  private async showReasons(ctx: Context, subscriptionId: string) {
    if (!this.isAdmin(ctx)) {
      return ctx.answerCbQuery('You are not allowed to do this.', { show_alert: true });
    }
    await ctx.answerCbQuery();
    await ctx
      .editMessageReplyMarkup({
        inline_keyboard: [
          [{ text: 'Invalid receipt', callback_data: `rr:1:${subscriptionId}` }],
          [{ text: 'Amount mismatch', callback_data: `rr:2:${subscriptionId}` }],
          [{ text: 'Duplicate receipt', callback_data: `rr:3:${subscriptionId}` }],
          [{ text: 'Suspected fraud', callback_data: `rr:4:${subscriptionId}` }],
          [{ text: '⬅ Back', callback_data: `back:${subscriptionId}` }],
        ],
      })
      .catch(() => undefined);
  }

  private async showMainButtons(ctx: Context, subscriptionId: string) {
    if (!this.isAdmin(ctx)) {
      return ctx.answerCbQuery('You are not allowed to do this.', { show_alert: true });
    }
    await ctx.answerCbQuery();
    await ctx
      .editMessageReplyMarkup(this.mainKeyboard(subscriptionId))
      .catch(() => undefined);
  }

  private mainKeyboard(subscriptionId: string) {
    return {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: `approve:${subscriptionId}` },
          { text: '❌ Reject', callback_data: `reject:${subscriptionId}` },
        ],
      ],
    };
  }


  private adminHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      microservice_admin_token: this.config
        .getOrThrow<string>('MICROSERVICE_ADMIN_TOKEN')
        .trim(),
    };

    for (const [header, envName] of Object.entries(OPTIONAL_ADMIN_HEADERS)) {
      const value = this.config.get<string>(envName)?.trim();
      if (value) headers[header] = value;
    }

    return headers;
  }

  private async handleDecision(
    ctx: Context,
    action: 'approve' | 'reject',
    subscriptionId: string,
    reason?: string,
  ) {
    if (!this.isAdmin(ctx)) {
      return ctx.answerCbQuery('You are not allowed to do this.', { show_alert: true });
    }

    if (this.processing.has(subscriptionId)) {
      return ctx.answerCbQuery('Already being processed...');
    }
    this.processing.add(subscriptionId);

    try {
      const base = this.config.getOrThrow<string>('SUBSCRIPTION_BASE_URL').replace(/\/+$/, '');
      const url = `${base}/admin/subscriptions/${subscriptionId}/${action}`;

      const adminName = [ctx.from!.first_name, ctx.from!.last_name].filter(Boolean).join(' ');

      const payload = action === 'reject' ? { reason } : {};

      const res = await fetch(url, {
        method: 'POST',
        headers: this.adminHeaders(),
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);

      await ctx.answerCbQuery(action === 'approve' ? 'Approved ✅' : 'Rejected ❌');
      const msg: any = ctx.callbackQuery?.message;
      const original: string = msg?.caption ?? msg?.text ?? '';
      const verdict =
        action === 'approve' ? '✅ APPROVED' : `❌ REJECTED (${reason})`;
      const finalText = `${original}\n\n${verdict} by ${adminName}`;

      if (msg?.caption !== undefined) {
        await ctx.editMessageCaption(finalText);
      } else {
        await ctx.editMessageText(finalText);
      }
    } catch (err) {
      const cause = (err as any)?.cause;
      this.logger.warn(
        `${action} failed for ${subscriptionId}: ${(err as Error).message}` +
          (cause ? ` | cause: ${cause.code ?? ''} ${cause.message ?? cause}` : ''),
      );
      await ctx
        .answerCbQuery('Failed. It may already be processed, or the API refused.', {
          show_alert: true,
        })
        .catch(() => undefined);
    } finally {
      this.processing.delete(subscriptionId);
    }
  }

  async notifyPayment(n: PaymentNotice) {
    const text = [
      '💰 New payment submitted',
      `Subscription_ID: ${n.subscriptionId}`,
      n.paymentId ? `Payment: ${n.paymentId}` : null,
      `User_ID: ${n.userId ?? '-'}`,
      n.amount !== undefined ? `Amount: ${n.amount}` : null,
    ]
      .filter((line) => line !== null)
      .join('\n');

    const replyMarkup = this.mainKeyboard(n.subscriptionId);

    // Send to the group topic if configured, otherwise DM each admin
    const targets: { chatId: string; threadId?: string }[] = this.chatId
      ? [{ chatId: this.chatId, threadId: this.threadId }]
      : this.adminIds.map((id) => ({ chatId: id }));

    for (const t of targets) {
      try {
        if (n.receipt) {
          const form = new FormData();
          form.append('chat_id', t.chatId);
          if (t.threadId) form.append('message_thread_id', t.threadId);
          form.append('caption', text);
          form.append('reply_markup', JSON.stringify(replyMarkup));
          form.append(
            'document',
            new Blob([new Uint8Array(n.receipt.buffer)], { type: n.receipt.mimetype }),
            n.receipt.filename,
          );
          await this.call('sendDocument', form);
        } else {
          await this.call(
            'sendMessage',
            JSON.stringify({
              chat_id: t.chatId,
              ...(t.threadId ? { message_thread_id: Number(t.threadId) } : {}),
              text,
              reply_markup: replyMarkup,
            }),
            { 'Content-Type': 'application/json' },
          );
        }
      } catch (err) {
        this.logger.warn(`Could not message ${t.chatId}: ${(err as Error).message}`);
      }
    }
  }

  private async call(method: string, body: BodyInit, headers?: Record<string, string>) {
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers,
      body,
    });
    if (!res.ok) throw new Error(`Telegram ${res.status}: ${await res.text()}`);
  }
}