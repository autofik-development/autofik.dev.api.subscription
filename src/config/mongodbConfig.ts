export interface MongoDbConfig {
  uri: string;
  database: string;
  options: {
    authSource: string;
    connectTimeoutMS: number;
  };
}

export const mongodbConfig = (): MongoDbConfig => ({
  uri: process.env.MONGODB_URI ?? 'mongodb://localhost:27017',
  database: process.env.MONGODB_DATABASE ?? 'autofik_subscription',
  options: {
    authSource: process.env.MONGODB_AUTH_SOURCE ?? 'admin',
    connectTimeoutMS: Number(process.env.MONGODB_CONNECT_TIMEOUT_MS ?? 3000),
  },
});
