import {
  Body,
  Controller,
  Get,
  Headers,
  Logger,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { errorMessage, errorStack } from '../utils/errorUtils';
import { successResponse } from '../utils/responseUtils';
import {
  ApproveSubscriptionDto,
  ChangeSubscriptionPlanDto,
  CreateSubscriptionDto,
  CurrentUserDto,
  RejectSubscriptionDto,
} from '../dto';
import type { SubscriptionStatus, UserRole } from '../enum';
import { SubscriptionService } from '../service/subscription';
import { AuthUser } from '../graphql/context/authUserContext';

const DEFAULT_TEMP_USER_ID = '00000000-0000-4000-8000-000000000001';
const DEFAULT_TEMP_ADMIN_ID = '00000000-0000-4000-8000-000000000999';
const DEFAULT_TEMP_ROLE: UserRole = 'MECHANIC';

const USER_ROLE_HEADER = {
  name: 'x-user-role',
  required: false,
  description: 'GARAGE | MECHANIC | CUSTOM (defaults to MECHANIC if omitted)',
};
const PUBLISHABLE_KEY_HEADER = {
  name: 'x-publishable-api-key',
  required: false,
  description:
    'Medusa store publishable key (falls back to MEDUSA_PUBLISHABLE_API_KEY env var)',
};
const AUTHORIZATION_HEADER = {
  name: 'authorization',
  required: true,
  description:
    "Bearer access token. The caller's userId/role are resolved from the user service and cannot be supplied directly.",
};

@ApiTags('plans')
@Controller('plans')
export class PlanController {
  private readonly logger = new Logger(PlanController.name);

  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  @ApiOperation({ summary: 'List plans available for the caller role' })
  @ApiHeader(USER_ROLE_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findAll(
    @Headers('x-user-role') userRole?: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`findAll start userRole=${userRole ?? 'all'}`);

    try {
      
      const user = userRole ? toCurrentUser(undefined, userRole) : undefined;
      const plans = await this.subscriptionService.getPlans(
        user,
        publishableKey,
      );

      this.logger.log(`findAll success count=${plans.length}`);

      return successResponse(
        plans,
        'Plans retrieved successfully',
        'PLAN_LIST_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findAll failed userRole=${userRole ?? 'all'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get(':planId')
  @ApiOperation({ summary: 'Get a plan by id' })
  @ApiParam({ name: 'planId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findOne(
    @Param('planId') planId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`findOne start planId=${planId}`);

    try {
      const plan = await this.subscriptionService.getPlan(
        planId,
        undefined,
        publishableKey,
      );

      this.logger.log(`findOne success planId=${planId}`);

      return successResponse(
        plan,
        'Plan retrieved successfully',
        'PLAN_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findOne failed planId=${planId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

@ApiTags('subscriptions')
@Controller('subscriptions')
export class SubscriptionController {
  private readonly logger = new Logger(SubscriptionController.name);

  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Post()
  @ApiOperation({ summary: 'Create a draft subscription for a plan' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({ type: CreateSubscriptionDto })
  async create(
    @AuthUser() user: CurrentUserDto,
    @Body() body: CreateSubscriptionDto,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`create start userId=${user.id}`);

    try {
      const subscription = await this.subscriptionService.createSubscription(
        user,
        body,
        publishableKey,
      );

      this.logger.log(`create success subscriptionId=${subscription.id}`);

      return successResponse(
        subscription,
        'Subscription created successfully',
        'SUBSCRIPTION_CREATE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `create failed userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Patch(':subscriptionId/plan')
  @ApiOperation({ summary: 'Change the plan on a draft subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({ type: ChangeSubscriptionPlanDto })
  async changePlan(
    @AuthUser() user: CurrentUserDto,
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ChangeSubscriptionPlanDto,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(
      `changePlan start subscriptionId=${subscriptionId} userId=${user.id}`,
    );

    try {
      const subscription =
        await this.subscriptionService.changeSubscriptionPlan(
          user,
          subscriptionId,
          body,
          publishableKey,
        );

      this.logger.log(`changePlan success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription plan changed successfully',
        'SUBSCRIPTION_PLAN_UPDATE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `changePlan failed subscriptionId=${subscriptionId} userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get('me')
  @ApiOperation({ summary: `Get the caller's current subscription` })
  @ApiHeader(AUTHORIZATION_HEADER)
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findCurrent(
    @AuthUser() user: CurrentUserDto,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`findCurrent start userId=${user.id}`);

    try {
      const subscription =
        await this.subscriptionService.getCurrentSubscription(
          user,
          publishableKey,
        );

      this.logger.log(`findCurrent success userId=${user.id}`);

      return successResponse(
        subscription,
        'Current subscription retrieved successfully',
        'SUBSCRIPTION_GET_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findCurrent failed userId=${user.id}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

@ApiTags('admin/subscriptions')
@Controller('admin/subscriptions')
export class AdminSubscriptionController {
  private readonly logger = new Logger(AdminSubscriptionController.name);

  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get()
  @ApiOperation({
    summary: 'List subscriptions, optionally filtered by status',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['DRAFT', 'PENDING', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'REJECTED'],
  })
  async findByStatus(@Query('status') status?: SubscriptionStatus) {
    this.logger.log(`findByStatus start status=${status ?? 'all'}`);

    try {
      const subscriptions =
        await this.subscriptionService.listAdminSubscriptions(status);

      this.logger.log(`findByStatus success count=${subscriptions.length}`);

      return successResponse(
        subscriptions,
        'Subscriptions retrieved successfully',
        'ADMIN_SUBSCRIPTION_LIST_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findByStatus failed status=${status ?? 'all'}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Get(':subscriptionId')
  @ApiOperation({ summary: 'Get subscription + plan + latest payment detail' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  async findDetail(
    @Param('subscriptionId') subscriptionId: string,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    this.logger.log(`findDetail start subscriptionId=${subscriptionId}`);

    try {
      const detail = await this.subscriptionService.getAdminSubscriptionDetail(
        subscriptionId,
        publishableKey,
      );

      this.logger.log(`findDetail success subscriptionId=${subscriptionId}`);

      return successResponse(
        detail,
        'Subscription detail retrieved successfully',
        'ADMIN_SUBSCRIPTION_DETAIL_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `findDetail failed subscriptionId=${subscriptionId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Post(':subscriptionId/approve')
  @ApiOperation({ summary: 'Approve a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({ type: ApproveSubscriptionDto })
  async approve(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: ApproveSubscriptionDto,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const adminId = body.adminId ?? DEFAULT_TEMP_ADMIN_ID;

    this.logger.log(
      `approve start subscriptionId=${subscriptionId} adminId=${adminId}`,
    );

    try {
      const subscription = await this.subscriptionService.approveSubscription(
        adminId,
        subscriptionId,
        publishableKey,
      );

      this.logger.log(`approve success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription approved successfully',
        'ADMIN_SUBSCRIPTION_APPROVE_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `approve failed subscriptionId=${subscriptionId} adminId=${adminId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }

  @Post(':subscriptionId/reject')
  @ApiOperation({ summary: 'Reject a pending subscription' })
  @ApiParam({ name: 'subscriptionId' })
  @ApiHeader(PUBLISHABLE_KEY_HEADER)
  @ApiBody({ type: RejectSubscriptionDto })
  async reject(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: RejectSubscriptionDto,
    @Headers('x-publishable-api-key') publishableKey?: string,
  ) {
    const adminId = body.adminId ?? DEFAULT_TEMP_ADMIN_ID;

    this.logger.log(
      `reject start subscriptionId=${subscriptionId} adminId=${adminId}`,
    );

    try {
      const subscription = await this.subscriptionService.rejectSubscription(
        adminId,
        subscriptionId,
        body,
        publishableKey,
      );

      this.logger.log(`reject success subscriptionId=${subscriptionId}`);

      return successResponse(
        subscription,
        'Subscription rejected successfully',
        'ADMIN_SUBSCRIPTION_REJECT_SUCCESS',
      );
    } catch (error) {
      this.logger.error(
        `reject failed subscriptionId=${subscriptionId} adminId=${adminId}: ${errorMessage(error)}`,
        errorStack(error),
      );

      throw error;
    }
  }
}

function toCurrentUser(userId?: string, userRole?: string): CurrentUserDto {
  return {
    id: userId ?? DEFAULT_TEMP_USER_ID,
    role: toUserRole(userRole),
  };
}

function toUserRole(value?: string): UserRole {
  const normalized = value?.trim().toUpperCase();

  if (normalized === 'GARAGE' || normalized === 'MECHANIC') {
    return normalized;
  }

  if (normalized === 'CUSTOM' || normalized === 'CUSTOMER') {
    return 'CUSTOM';
  }

  if (normalized === 'SHOP') {
    return 'GARAGE';
  }

  return DEFAULT_TEMP_ROLE;
}
