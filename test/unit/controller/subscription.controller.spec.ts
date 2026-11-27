import { BadRequestException, Logger } from '@nestjs/common';
import {
  AdminSubscriptionController,
  PlanController,
  SubscriptionController,
} from '../../../src/controller/subscription.controller';
import type { CurrentUserDto } from '../../../src/dto';
import type { SubscriptionService } from '../../../src/service/subscription.service';

describe('Subscription controllers', () => {
  const user: CurrentUserDto = { id: 'u-1', role: 'MECHANIC' };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('PlanController', () => {
    it('passes subscriber x-user-role as synthetic user or undefined for non-subscriber headers', async () => {
      const getPlans = jest.fn().mockResolvedValue([{ id: 'plan_1' }]);
      const getPlan = jest.fn().mockResolvedValue({ id: 'plan_1' });
      const controller = new PlanController({
        getPlans,
        getPlan,
      } as unknown as SubscriptionService);

      const listRes = await controller.findAll('  user  ');
      expect(getPlans).toHaveBeenCalledWith({ id: '', role: 'user' });
      expect(listRes.code).toBe('PLAN_LIST_SUCCESS');

      await controller.findAll('admin');
      expect(getPlans).toHaveBeenLastCalledWith(undefined);

      await controller.findAll(undefined);
      expect(getPlans).toHaveBeenLastCalledWith(undefined);

      const oneRes = await controller.findOne('plan_1');
      expect(getPlan).toHaveBeenCalledWith('plan_1', undefined);
      expect(oneRes.code).toBe('PLAN_GET_SUCCESS');
    });
  });

  describe('SubscriptionController', () => {
    it('creates subscription, changes plan, and gets current subscription', async () => {
      const sub = { id: 'sub-1', status: 'DRAFT' };
      const createSubscription = jest.fn().mockResolvedValue(sub);
      const changeSubscriptionPlan = jest.fn().mockResolvedValue(sub);
      const getCurrentSubscription = jest.fn().mockResolvedValue(sub);
      const controller = new SubscriptionController({
        createSubscription,
        changeSubscriptionPlan,
        getCurrentSubscription,
      } as unknown as SubscriptionService);

      const created = await controller.create(user, { planId: 'plan_pro' });
      expect(createSubscription).toHaveBeenCalledWith(user, {
        planId: 'plan_pro',
      });
      expect(created.code).toBe('SUBSCRIPTION_CREATE_SUCCESS');

      const changed = await controller.changePlan(user, 'sub-1', {
        planId: 'plan_std',
      });
      expect(changeSubscriptionPlan).toHaveBeenCalledWith(user, 'sub-1', {
        planId: 'plan_std',
      });
      expect(changed.code).toBe('SUBSCRIPTION_PLAN_UPDATE_SUCCESS');

      const current = await controller.findCurrent(user);
      expect(getCurrentSubscription).toHaveBeenCalledWith(user);
      expect(current.code).toBe('SUBSCRIPTION_GET_SUCCESS');
    });

    it('rethrows service errors from SubscriptionController', async () => {
      const createSubscription = jest
        .fn()
        .mockRejectedValue(new BadRequestException('bad plan'));
      const controller = new SubscriptionController({
        createSubscription,
      } as unknown as SubscriptionService);

      await expect(controller.create(user, { planId: 'bad' })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('AdminSubscriptionController', () => {
    it('lists subscriptions, gets detail, approves, and rejects', async () => {
      const detail = {
        subscription: { id: 'sub-1' },
        plan: { id: 'plan_pro' },
      };
      const listAdminSubscriptions = jest.fn().mockResolvedValue([]);
      const getAdminSubscriptionDetail = jest.fn().mockResolvedValue(detail);
      const approveSubscription = jest.fn().mockResolvedValue(detail);
      const rejectSubscription = jest.fn().mockResolvedValue(detail);
      const controller = new AdminSubscriptionController({
        listAdminSubscriptions,
        getAdminSubscriptionDetail,
        approveSubscription,
        rejectSubscription,
      } as unknown as SubscriptionService);

      const listRes = await controller.findByStatus('PENDING');
      expect(listAdminSubscriptions).toHaveBeenCalledWith('PENDING');
      expect(listRes.code).toBe('ADMIN_SUBSCRIPTION_LIST_SUCCESS');

      const detailRes = await controller.findDetail('sub-1');
      expect(getAdminSubscriptionDetail).toHaveBeenCalledWith('sub-1');
      expect(detailRes.code).toBe('ADMIN_SUBSCRIPTION_DETAIL_SUCCESS');

      const approveRes = await controller.approve(undefined, 'sub-1');
      expect(approveSubscription).toHaveBeenCalledWith(undefined, 'sub-1');
      expect(approveRes.code).toBe('ADMIN_SUBSCRIPTION_APPROVE_SUCCESS');

      const rejectRes = await controller.reject('admin-1', 'sub-1', {
        reason: 'INVALID_RECEIPT',
      });
      expect(rejectSubscription).toHaveBeenCalledWith('admin-1', 'sub-1', {
        reason: 'INVALID_RECEIPT',
      });
      expect(rejectRes.code).toBe('ADMIN_SUBSCRIPTION_REJECT_SUCCESS');
    });
  });
});
