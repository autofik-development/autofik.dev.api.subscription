export type SubscriptionStatus = 'active' | 'inactive' | 'canceled';

export interface Subscription {
  id: string;
  customerName: string;
  customerEmail: string;
  plan: string;
  status: SubscriptionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSubscriptionInput {
  customerName: string;
  customerEmail: string;
  plan: string;
  status?: SubscriptionStatus;
}

export interface UpdateSubscriptionInput {
  customerName?: string;
  customerEmail?: string;
  plan?: string;
  status?: SubscriptionStatus;
}
