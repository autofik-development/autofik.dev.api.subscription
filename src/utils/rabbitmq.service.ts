import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import * as amqplib from 'amqplib';
import { rabbitmqConfig } from '../config/rabbitmq.config';
import { errorMessage, errorStack } from './error.util';

@Injectable()
export class RabbitMQService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RabbitMQService.name);
  private readonly config = rabbitmqConfig();
  private connection?: amqplib.ChannelModel;
  private channel?: amqplib.Channel;
  private readonly readyPromise: Promise<void>;
  private readyResolve?: () => void;

  constructor() {
    this.readyPromise = new Promise((resolve) => {
      this.readyResolve = resolve;
    });
  }

  async onModuleInit(): Promise<void> {
    this.connection = await amqplib.connect(this.config.uri);
    this.connection.on('error', (error: Error) =>
      this.logger.error(`RabbitMQ connection error: ${error.message}`),
    );
    this.connection.on('close', () =>
      this.logger.warn('RabbitMQ connection closed'),
    );

    this.channel = await this.connection.createChannel();
    await this.channel.assertExchange(this.config.exchange, 'topic', {
      durable: true,
    });

    this.logger.log(
      `Connected to RabbitMQ (exchange: ${this.config.exchange})`,
    );

    this.readyResolve?.();
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
    await this.connection?.close();
  }

  publish(routingKey: string, payload: unknown): void {
    try {
      const channel = this.requireChannel();
      channel.publish(
        this.config.exchange,
        routingKey,
        Buffer.from(JSON.stringify(payload)),
        { contentType: 'application/json', persistent: true },
      );
    } catch (error) {
      this.logger.error(
        `Failed to publish routingKey=${routingKey} exchange=${this.config.exchange}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  async subscribe(
    queue: string,
    routingKey: string,
    handler: (payload: unknown) => Promise<void> | void,
  ): Promise<void> {
    await this.readyPromise;
    const channel = this.requireChannel();

    this.logger.log(
      `Subscribing to RabbitMQ queue=${queue} routingKey=${routingKey}`,
    );
    await channel.assertQueue(queue, { durable: true });
    await channel.bindQueue(queue, this.config.exchange, routingKey);

    const consumer = await channel.consume(
      queue,
      (message) => {
        if (!message) {
          return;
        }

        // Parse and call inside the promise chain: a non-JSON body or a handler
        // that throws synchronously must end in a nack (dead-letter), never in
        // an exception escaping the amqplib dispatcher / an unacked message.
        void Promise.resolve()
          .then(() => handler(JSON.parse(message.content.toString())))
          .then(() => channel.ack(message))
          .catch((error) => {
            this.logger.error(
              `Error handling message from ${queue}: ${errorMessage(error)}`,
              errorStack(error),
            );
            channel.nack(message, false, false);
          });
      },
      { noAck: false },
    );

    this.logger.log(
      `RabbitMQ consumer registered for queue=${queue} tag=${consumer.consumerTag}`,
    );
  }

  private requireChannel(): amqplib.Channel {
    if (!this.channel) {
      throw new Error('RabbitMQ channel is not initialized');
    }

    return this.channel;
  }
}
