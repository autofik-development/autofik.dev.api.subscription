import { mongodbConfig } from '../../../src/config/mongodb.config';
import { oneSignalConfig } from '../../../src/config/one-signal.config';
import { rabbitmqConfig } from '../../../src/config/rabbitmq.config';
import { redisConfig } from '../../../src/config/redis.config';
import { s3Config } from '../../../src/config/s3.config';
import { telegramConfig } from '../../../src/config/telegram.config';

describe('config helpers', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('mongodbConfig', () => {
    it('returns defaults when environment variables are unset', () => {
      delete process.env.MONGODB_URI;
      delete process.env.MONGODB_DATABASE;
      process.env.NODE_ENV = 'test';

      expect(mongodbConfig()).toEqual({
        type: 'mongodb',
        url: 'mongodb://localhost:27017',
        database: 'autofik_subscription',
        synchronize: true,
        autoLoadEntities: true,
        logging: false,
      });
    });

    it('uses configured URI, database, and enables logging in development', () => {
      process.env.MONGODB_URI = 'mongodb://db.internal:27017';
      process.env.MONGODB_DATABASE = 'subs_dev';
      process.env.NODE_ENV = 'development';

      expect(mongodbConfig()).toEqual({
        type: 'mongodb',
        url: 'mongodb://db.internal:27017',
        database: 'subs_dev',
        synchronize: true,
        autoLoadEntities: true,
        logging: true,
      });
    });
  });

  describe('rabbitmqConfig', () => {
    it('returns defaults when env vars are unset', () => {
      delete process.env.RABBITMQ_URI;
      delete process.env.RABBITMQ_EXCHANGE;
      delete process.env.RABBITMQ_RETRY_DELAY_MS;
      delete process.env.RABBITMQ_MAX_RETRIES;

      expect(rabbitmqConfig()).toEqual({
        uri: 'amqp://localhost:5672',
        exchange: 'autofik.billing',
        retryDelayMs: 10_000,
        maxRetries: 3,
      });
    });

    it('parses valid overrides and handles zero retry delay vs zero max retries', () => {
      process.env.RABBITMQ_URI = 'amqp://mq.local:5672';
      process.env.RABBITMQ_EXCHANGE = 'custom.exchange';
      process.env.RABBITMQ_RETRY_DELAY_MS = '0';
      process.env.RABBITMQ_MAX_RETRIES = '0';

      expect(rabbitmqConfig()).toEqual({
        uri: 'amqp://mq.local:5672',
        exchange: 'custom.exchange',
        retryDelayMs: 10_000,
        maxRetries: 0,
      });

      process.env.RABBITMQ_RETRY_DELAY_MS = '2500';
      process.env.RABBITMQ_MAX_RETRIES = '-1';
      expect(rabbitmqConfig()).toMatchObject({
        retryDelayMs: 2500,
        maxRetries: 3,
      });
    });
  });

  describe('redisConfig', () => {
    it('returns defaults and overrides', () => {
      delete process.env.REDIS_HOST;
      delete process.env.REDIS_PORT;
      delete process.env.REDIS_PASSWORD;
      delete process.env.REDIS_DB;

      expect(redisConfig()).toEqual({
        host: 'localhost',
        port: 6379,
        password: undefined,
        db: 0,
      });

      process.env.REDIS_HOST = 'redis.internal';
      process.env.REDIS_PORT = '6380';
      process.env.REDIS_PASSWORD = 'secret';
      process.env.REDIS_DB = '2';

      expect(redisConfig()).toEqual({
        host: 'redis.internal',
        port: 6380,
        password: 'secret',
        db: 2,
      });
    });
  });

  describe('s3Config', () => {
    it('reads defaults and custom S3 settings', () => {
      delete process.env.S3_REGION;
      delete process.env.S3_BUCKET_NAME;
      delete process.env.S3_FILE_URL;
      delete process.env.S3_ENDPOINT;
      delete process.env.S3_FORCE_PATH_STYLE;
      delete process.env.S3_ACCESS_KEY_ID;
      delete process.env.S3_SECRET_ACCESS_KEY;

      expect(s3Config()).toEqual({
        region: 'us-west-2',
        bucket: '',
        publicUrl: undefined,
        endpoint: undefined,
        forcePathStyle: false,
        accessKeyId: undefined,
        secretAccessKey: undefined,
      });

      process.env.S3_REGION = 'ap-southeast-1';
      process.env.S3_BUCKET_NAME = 'my-bucket';
      process.env.S3_FILE_URL = 'https://cdn.example.com';
      process.env.S3_ENDPOINT = 'http://minio:9000';
      process.env.S3_FORCE_PATH_STYLE = 'true';
      process.env.S3_ACCESS_KEY_ID = 'key';
      process.env.S3_SECRET_ACCESS_KEY = 'secret';

      expect(s3Config()).toEqual({
        region: 'ap-southeast-1',
        bucket: 'my-bucket',
        publicUrl: 'https://cdn.example.com',
        endpoint: 'http://minio:9000',
        forcePathStyle: true,
        accessKeyId: 'key',
        secretAccessKey: 'secret',
      });
    });
  });

  describe('telegramConfig', () => {
    it('trims values and parses thread id when provided', () => {
      process.env.TELEGRAM_BOT_TOKEN = '  bot-token  ';
      process.env.TELEGRAM_CHAT_ID = ' -1001234 ';
      process.env.TELEGRAM_MESSAGE_THREAD_ID = ' 77 ';

      expect(telegramConfig()).toEqual({
        botToken: 'bot-token',
        chatId: '-1001234',
        threadId: 77,
      });

      process.env.TELEGRAM_BOT_TOKEN = '   ';
      process.env.TELEGRAM_CHAT_ID = '';
      process.env.TELEGRAM_MESSAGE_THREAD_ID = '   ';

      expect(telegramConfig()).toEqual({
        botToken: undefined,
        chatId: undefined,
        threadId: undefined,
      });
    });
  });

  describe('oneSignalConfig', () => {
    it('returns empty strings by default and env overrides when set', () => {
      delete process.env.ONESIGNAL_APP_ID;
      delete process.env.ONESIGNAL_API_KEY;
      expect(oneSignalConfig()).toEqual({ appId: '', apiKey: '' });

      process.env.ONESIGNAL_APP_ID = 'app-1';
      process.env.ONESIGNAL_API_KEY = 'key-1';
      expect(oneSignalConfig()).toEqual({ appId: 'app-1', apiKey: 'key-1' });
    });
  });
});
