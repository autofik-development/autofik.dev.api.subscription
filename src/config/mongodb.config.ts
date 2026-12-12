import { type TypeOrmModuleOptions } from '@nestjs/typeorm';

export const mongodbConfig = (): TypeOrmModuleOptions => ({
  type: 'mongodb',
  url: process.env.MONGODB_URI,
  database: process.env.MONGODB_DATABASE,
  synchronize: true,
  autoLoadEntities: true,
  logging: process.env.NODE_ENV === 'development',
});
