export interface TelegramConfig {
  botToken?: string;
  chatId?: string;
  threadId?: number;
}

export const telegramConfig = (): TelegramConfig => ({
  botToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || undefined,
  chatId: process.env.TELEGRAM_CHAT_ID?.trim() || undefined,
  threadId: process.env.TELEGRAM_MESSAGE_THREAD_ID?.trim()
    ? Number(process.env.TELEGRAM_MESSAGE_THREAD_ID)
    : undefined,
});